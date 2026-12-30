import type { FrontendBatch } from "../project/batch.ts";
// The front end in the shared task pool: the WorkerPool seam of FrontendHost (fe/host.ts) maps to the driver's TaskPool. t3..t6 of each
// module is one "fe" task (worker-tasks.ts). The session carries its compile environment in WorkerEnvWire (fe/worker-env.ts). Segment bytes
// become SharedArrayBuffer (a cache-hit segment is a plain ArrayBuffer: copied once per batch, shared by the Workers, not cloned per task).
//
// MacroWorker: with the optional `macros: MacroExpander`, only modules that may contain macro calls go first to the separate MacroWorker
// isolate for expansion (modules with `mayHoldMacroSites` = false are skipped with no communication). The expanded TIR and the other modules then run
// t3..t6 on the DriverPool. The macro dependencies `macroDeps` and the project files read by the module's macros (`macroInputs`) are merged into the reply and written into the module's L2 HIR entry.
// With `pool === undefined` (`--jobs 1`), macros are still expanded by MacroExpander and `executeWorkerModulePayload` then runs serially on the calling thread.

import { ensureAligned8, viewUint8, type AlignedBuffer8, type ModuleKey } from "../../hir/ids.ts";
import type { CollectionEntry } from "../../hir/tree/segment.ts";
import { decodeTreeSeg } from "../../hir/wire/wire.ts";
import { ProgramIndex } from "../../fe/assemble/program.ts";
import { computeLineStartsUtf8, resolveRawDiag, sortDiagnostics } from "../../fe/diag.ts";
import type { RegExpValidator, MacroFinalizeReply, WorkerEnvWire, WorkerModulePayload, WorkerModuleReply, WorkerPool } from "../../fe/host.ts";
import { mayHoldMacroSites } from "../../fe/passes/t2/t2-macro.ts";
import { type ExpandedModuleEnvelope, type MacroBatch, type MacroExpandTask, type MacroExpander } from "../../fe/macro-worker.ts";
import { executeWorkerModulePayload, type WorkerModuleTaskPayload, type WorkerModuleTaskReply } from "../../fe/worker/compile-module.ts";
import { workerEnvFromWire } from "../../fe/worker-env.ts";
import type { MacroInput } from "../../fe/macro-input.ts";
import type { DriverPool } from "../pipeline.ts";
import type { FeReply } from "./worker-tasks.ts";

/** `b` on a SharedArrayBuffer (copied once per `memo` when it is not), so every Worker shares it instead of a clone. */
export function sharedBacking(b: AlignedBuffer8, memo: Map<AlignedBuffer8, AlignedBuffer8>): AlignedBuffer8 {
  if (typeof SharedArrayBuffer !== "undefined" && b.buffer instanceof SharedArrayBuffer) return b;
  let s = memo.get(b);
  if (s === undefined) {
    s = ensureAligned8(viewUint8(b), true);
    memo.set(b, s);
  }
  return s;
}

export class DriverFrontendPool implements WorkerPool<WorkerModulePayload, WorkerModuleReply> {
  private readonly pool: DriverPool | undefined;
  private readonly onPhase: ((name: string) => void) | undefined;
  private readonly macros: MacroExpander | undefined;

  /** Validates a cached module's `macroInputs` (WorkerPool.readMacroInput); only a pool with macros has them. */
  readonly readMacroInput: ((path: string) => MacroInput) | undefined;

  private readonly validateRegExp: RegExpValidator | undefined;

  constructor(pool: DriverPool | undefined, macros?: MacroExpander, validateRegExp?: RegExpValidator | undefined, onPhase?: (name: string) => void) {
    this.validateRegExp = validateRegExp;
    this.onPhase = onPhase;
    this.pool = pool;
    this.macros = macros;
    this.readMacroInput = macros === undefined ? undefined : (path) => macros.readInput(path);
  }

  get hasMacroFinalizers(): boolean {
    return this.macros?.hasFinalizers === true;
  }

  async finalizeMacros(batch: MacroBatch, collections: readonly CollectionEntry[]): Promise<MacroFinalizeReply> {
    if (this.macros === undefined || !this.macros.hasFinalizers) {
      return { kind: "finalize", ok: true, modules: [], inputs: [], assets: [] };
    }
    this.onPhase?.("macro-collect");
    try { return await this.macros.finalize(batch, collections); }
    finally { this.onPhase?.("macro-finalize"); }
  }

  async mapModules(tasks: readonly WorkerModulePayload[], env: WorkerEnvWire): Promise<readonly WorkerModuleReply[]> {
    if (tasks.length === 0) return [];
    // The typed macro executor on the Worker side is only Noop: if the session host has its own non-MacroExpander executor, fail loudly instead of degrading silently
    if (env.macroRunner !== "noop") {
      throw new Error("[ICE] DriverFrontendPool runs typed macros with NoopMacroRunner only, but the session's host has its own MacroRunner; use the in-process InlineSerialWorkerPool");
    }
    // BatchSender transmits one program index per batch. Split mixed snapshots before macro expansion too.
    const replies: WorkerModuleReply[] = [];
    let start = 0;
    for (let i = 1; i <= tasks.length; i++) {
      const first = tasks[start]!;
      if (i < tasks.length && tasks[i]!.programBacking === first.programBacking &&
          tasks[i]!.moduleTirBackings === first.moduleTirBackings) continue;
      if (start === 0 && i === tasks.length) return this.mapBatch(tasks, env);
      for (const reply of await this.mapBatch(tasks.slice(start, i), env)) replies.push(reply);
      start = i;
    }
    return replies;
  }

  private async mapBatch(tasks: readonly WorkerModulePayload[], env: WorkerEnvWire): Promise<readonly WorkerModuleReply[]> {
    const first = tasks[0]!;
    const memo = new Map<AlignedBuffer8, AlignedBuffer8>();
    const tirs = new Map<ModuleKey, AlignedBuffer8>();
    for (const [k, b] of first.moduleTirBackings) tirs.set(k, sharedBacking(b, memo));
    const programBacking = sharedBacking(first.programBacking, memo);

    const batch: FrontendBatch = { programBacking, moduleTirBackings: tirs };

    // Expand only modules that may hold macro sites in the independent MacroWorker isolate(s)
    const expanded = new Map<number, ExpandedModuleEnvelope>();
    const out: WorkerModuleTaskReply[] = new Array<WorkerModuleTaskReply>(tasks.length);

    if (this.macros !== undefined && this.macros.registry.size > 0) {
      const program = ProgramIndex.fromBacking(programBacking, tirs);
      const macroTasks: MacroExpandTask[] = [];
      const macroTaskIndices: number[] = [];
      for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i] as WorkerModuleTaskPayload;
        const seg = decodeTreeSeg(t.tirBacking);
        if (!mayHoldMacroSites(seg, this.macros.registry, program)) continue;
        macroTasks.push({
          moduleKey: t.moduleKey,
          file: t.file ?? (t.moduleKey as string),
          tirBacking: sharedBacking(t.tirBacking, memo),
        });
        macroTaskIndices.push(i);
      }
      if (macroTasks.length > 0) {
        this.onPhase?.("macro-prepare");
        const replies = await this.macros.expand({ ...batch, stdBind: env.stdBind }, macroTasks, this.pool === undefined);
        this.onPhase?.("macro-expand");
        for (let k = 0; k < replies.length; k++) {
          const idx = macroTaskIndices[k]!;
          expanded.set(idx, replies[k]!);
        }
      }
    }

    // Strip macroRegistry & importTriggers for downstream t3..t6 workers (t2-macro already ran in MacroWorker)
    const downstreamEnv: WorkerEnvWire =
      this.macros !== undefined ? { ...env, macroRegistry: undefined, importTriggers: undefined } : env;

    const runnable: { readonly index: number; readonly payload: WorkerModuleTaskPayload }[] = [];
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i] as WorkerModuleTaskPayload;
      const reply = expanded.get(i);
      if (reply !== undefined && !reply.ok) {
        const lines = t.origLineStarts ?? (t.origBytes !== undefined ? computeLineStartsUtf8(t.origBytes) : decodeTreeSeg(t.tirBacking).lineStarts);
        out[i] = { ok: false, macroInputs: reply.inputs, diagnostics: sortDiagnostics(reply.diagnostics.map(d => resolveRawDiag(d, lines, t.origBytes))) };
        continue;
      }
      runnable.push({
        index: i,
        payload: {
          ...t,
          tirBacking: sharedBacking(reply?.tirBacking ?? t.tirBacking, memo),
          startStage: reply === undefined ? undefined : "T3", expandedWork: reply?.work,
          ...batch,
        },
      });
    }

    if (runnable.length > 0) {
      let replies: readonly WorkerModuleTaskReply[];
      if (this.pool !== undefined) {
        const envId = this.pool.newBatchId();
        const feReplies = await Promise.all(
          runnable.map(({ payload }) =>
            this.pool!.run({ kind: "fe", envId, env: downstreamEnv, payload }, payload.tirBacking.byteLength) as Promise<FeReply>,
          ),
        );
        replies = feReplies.map((r) => {
          if (r.kind === "fe-error") throw new Error(r.message);
          return r.reply;
        });
      } else {
        const handlerEnv = { ...workerEnvFromWire(downstreamEnv), t5Options: { validateRegExp: this.validateRegExp } };
        replies = runnable.map(({ payload }) => executeWorkerModulePayload(payload, handlerEnv));
      }

      for (let k = 0; k < runnable.length; k++) {
        const idx = runnable[k]!.index;
        const r = replies[k]!;
        const envelope = expanded.get(idx);
        if (r.ok && envelope?.ok) {
          const t = runnable[k]!.payload;
          const lines = t.origLineStarts ?? (t.origBytes !== undefined ? computeLineStartsUtf8(t.origBytes) : decodeTreeSeg(t.tirBacking).lineStarts);
          out[idx] = { ...r, macroDeps: envelope.macroDeps, macroInputs: envelope.inputs,
            warnings: sortDiagnostics([...(r.warnings ?? []), ...envelope.warnings.map(d => resolveRawDiag(d, lines, t.origBytes))]) };
        } else out[idx] = r.ok || envelope === undefined ? r : { ...r, macroInputs: envelope.inputs };
      }
    }
    return out;
  }
}

// A client of the checker, wherever the checker runs: it orders the modules of a wave and turns the answers into segments and located
// diagnostics. Nothing here imports the native module, so a test in Node uses it over the checker of a native process.
import type { ModuleKey } from "../../hir/ids.ts";
import { decodeTreeSeg } from "../../hir/wire/wire.ts";
import { resolveRawDiag, sortDiagnostics } from "../diag.ts";
import { SnapshotClient, type LithEmitTirModuleReq, type LithEmitTirReq, type LithEmitTirRes } from "../checker/snapshot-client.ts";
import type { EmittedTir, TirProgram, TirReply, TirTask, TirThreads } from "./protocol.ts";

/** The code of the diagnostic for a failure of the checker itself */
const CHECKER_FAILED = "TSS0021";

/** Modules of one wave have no order: the threads take the longest first. */
const costOf = (m: LithEmitTirModuleReq): number => m.origBytes?.byteLength ?? 0;

export abstract class WaveClient extends SnapshotClient {
  /** The tables of the last request. A round gives the same objects until it has more modules. */
  private last: { readonly req: LithEmitTirReq; readonly program: TirProgram } | undefined;

  /** The number of the session that the tasks name. */
  protected abstract sessionId(): number;
  protected abstract newProgramId(): string;
  /** `tasks`, the most expensive first; the answers in the same order. A failure is an answer. */
  protected abstract emitWave(tasks: readonly TirTask[], costs: readonly number[]): Promise<readonly TirReply[]>;

  private programOf(req: LithEmitTirReq): TirProgram {
    const last = this.last;
    if (last !== undefined && last.req.moduleKeys === req.moduleKeys && last.req.stdRoot === req.stdRoot && last.req.macroDecorators === req.macroDecorators) return last.program;
    const keys: Readonly<Record<string, ModuleKey>> = req.moduleKeys ?? {}, moduleKeys = new Map<string, ModuleKey>();
    for (const file of Object.keys(keys)) moduleKeys.set(file, keys[file]!);
    const program: TirProgram = { id: this.newProgramId(), moduleKeys, stdRoot: req.stdRoot ?? "", macroDecorators: new Set(req.macroDecorators ?? []) };
    this.last = { req, program };
    return program;
  }

  async emitModulesTir(req: LithEmitTirReq): Promise<LithEmitTirRes[]> {
    const program = this.programOf(req), of = { session: this.sessionId(), snapshot: req.snapshot, project: req.project };
    const order = req.modules.map((_, i) => i).sort((a, b) => costOf(req.modules[b]!) - costOf(req.modules[a]!));
    const wave = await this.emitWave(order.map((i): TirTask => {
      const m = req.modules[i]!;
      return { kind: "tir", program, of, module: { file: m.file, moduleKey: m.moduleKey, role: m.role, allowTopLevelAwait: m.allowTopLevelAwait, assets: m.assets } };
    }), order.map((i) => costOf(req.modules[i]!)));
    const replies: TirReply[] = new Array<TirReply>(order.length);
    order.forEach((i, at) => { replies[i] = wave[at]!; });
    return replies.map((r, i) => r.kind === "tir" ? resultOf(r.emitted, req.modules[i]!) : failureOf(r.message, req.modules[i]!));
  }
}

/** The tasks of a wave on the threads of a pool. All answers are awaited, also after an error: nothing may refer to the snapshot when this returns. */
export async function emitOnThreads(threads: TirThreads, tasks: readonly TirTask[], costs: readonly number[]): Promise<TirReply[]> {
  const replies: TirReply[] = new Array<TirReply>(tasks.length);
  let next = 0;
  const work = async (): Promise<void> => {
    while (next < tasks.length) {
      const i = next++, task = tasks[i]!;
      // A thread that died takes the task with it, not the others of the wave.
      replies[i] = await threads.emit(task, costs[i]!).catch((e: unknown): TirReply => ({ kind: "tir-error", message: `${task.module.moduleKey}: ${e instanceof Error ? e.message : String(e)}` }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(threads.count, tasks.length) }, work));
  return replies;
}

/** An error of the compiler in one module is a diagnostic of it: the others of the wave are reported too, and a watch session goes on. */
function failureOf(message: string, m: LithEmitTirModuleReq): LithEmitTirRes {
  const raw = { code: CHECKER_FAILED, message: `[ICE] the checker failed on ${message}`, file: m.file, utf8Pos: 0, utf8End: 0 };
  return { ok: false, sourceHash: undefined, diagnostics: [resolveRawDiag(raw, m.origLineStarts, m.origBytes)] };
}

function resultOf(r: EmittedTir, m: LithEmitTirModuleReq): LithEmitTirRes {
  if (r.ok) return { ok: true, declHash: r.declHash, sourceHash: r.sourceHash, externalDeps: r.externalDeps, tirSeg: decodeTreeSeg(r.ltre) };
  const located = r.diagnostics.map((d) => resolveRawDiag({ code: d.code, message: d.message, file: m.file, utf8Pos: d.pos, utf8End: d.end }, m.origLineStarts, m.origBytes));
  return { ok: false, sourceHash: r.sourceHash, diagnostics: sortDiagnostics(located) };
}

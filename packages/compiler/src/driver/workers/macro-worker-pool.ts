// @typelith/compiler/driver 1..K independent MacroWorker isolates.
// Each Worker runs the closed-world MacroWorker program in its own Isolate & Heap via `startProgramWorker`
// (passing full 64-bit `bigint` `ProgramEntries`, never 53-bit double). Messages (`MacroMessage` / `MacroReply`)
// cross directly over `lith:worker` `postMessage` via the native cross-ProgramInfo `adopt_foreign` for
// SharedArrayBuffer / TypedArray / Map / Array / Record / String — ZERO `#ffi` smuggling, ZERO `macro-wire.ts`.

import type { AlignedBuffer8, DefKey, ModuleKey } from "../../hir/ids.ts";
import type { CollectionEntry } from "../../hir/tree/segment.ts";
import type {
  MacroBatch, ExpandedModuleEnvelope, MacroExpandTask, MacroExpander, MacroFileReader, MacroFinalizeReply, MacroMessage, MacroProjectInfo,
  MacroReply, MacroRequest, MacroResponse,
} from "../../fe/macro-worker.ts";
import type { ProgramEntries, ProgramWorker } from "../codegen/backend.ts";
import { macroInputOf, physicalMacroInput, type MacroInput } from "../../fe/macro-input.ts";
import { sharedBacking } from "./fe-pool.ts";

type Phase = "Starting" | "Initializing" | "Ready" | "Stopping" | "Dead";

interface Pending {
  readonly resolve: (reply: MacroReply | undefined) => void;
  readonly reject: (error: Error) => void;
}

interface Slot {
  readonly worker: ProgramWorker;
  readonly pending: Map<number, Pending>;
  phase: Phase;
  init: Promise<MacroReply | undefined> | undefined;
  envId: number;
}

export type ProgramWorkerSpawner = (program: ProgramEntries) => ProgramWorker;

export class MacroWorkerPool implements MacroExpander {
  readonly registry: ReadonlySet<DefKey>;
  readonly hasFinalizers: boolean;
  private readonly program: ProgramEntries;
  private readonly project: MacroProjectInfo;
  private readonly limit: number;
  private readonly optionsByMacro: ReadonlyMap<string, unknown>;
  private readonly dirByMacro: ReadonlyMap<string, string>;
  private readonly maxDepth: number | undefined;
  private readonly spawn: ProgramWorkerSpawner;
  private readonly readFile: MacroFileReader;
  private readonly slots: Slot[] = [];
  private readonly stopping = new Set<Slot>();
  private nextId = 1;
  private batch: MacroBatch | undefined;
  private shared: MacroBatch | undefined;
  private envId = 0;

  constructor(
    program: ProgramEntries,
    limit: number,
    registry: ReadonlySet<DefKey>,
    hasFinalizers: boolean,
    optionsByMacro: ReadonlyMap<string, unknown>,
    maxDepth: number | undefined,
    spawn: ProgramWorkerSpawner,
    project: MacroProjectInfo = { dir: "", dev: true, locales: ["en"] },
    readFile: MacroFileReader = () => undefined,
    dirByMacro: ReadonlyMap<string, string> = new Map(),
  ) {
    this.dirByMacro = dirByMacro;
    this.project = project;
    this.readFile = readFile;
    this.program = program;
    this.limit = Math.max(1, limit);
    this.registry = registry;
    this.hasFinalizers = hasFinalizers;
    this.optionsByMacro = optionsByMacro;
    this.maxDepth = maxDepth;
    this.spawn = spawn;
  }

  private stop(slot: Slot, error: Error): void {
    if (slot.phase === "Dead" || slot.phase === "Stopping") return;
    slot.phase = "Stopping";
    this.slots.splice(this.slots.indexOf(slot), 1);
    this.stopping.add(slot);
    for (const w of slot.pending.values()) w.reject(error);
    slot.pending.clear();
  }

  private start(): Slot {
    const slot: Slot = { worker: this.spawn(this.program), phase: "Starting", pending: new Map(), envId: 0, init: undefined };
    this.slots.push(slot);
    slot.worker.on("message", (m: unknown): void => {
      const response = m as MacroResponse;
      const waiter = slot.pending.get(response.reqId);
      if (waiter === undefined) return; // duplicate or late, including after exit
      slot.pending.delete(response.reqId);
      waiter.resolve(response.reply);
    });
    // The error notice precedes exit. Keep ownership until then so close cannot unload live JIT code.
    slot.worker.on("error", (error: unknown): void => {
      const text = "a macro left an error uncaught: " + ((error as { stack?: string } | undefined)?.stack ?? String(error));
      if (slot.pending.size === 0) console.error(text); // it came after the answer, and no request can carry it
      this.stop(slot, new Error(text, { cause: error }));
    });
    slot.worker.on("exit", (code: unknown): void => {
      this.stop(slot, new Error(`a MacroWorker exited (code ${String(code)}) with requests pending`));
      slot.phase = "Dead";
      this.stopping.delete(slot);
    });
    return slot;
  }

  /** The host reads the file's bytes as the workers do: validates recorded `macroInputs`. */
  readInput(path: string): MacroInput {
    return macroInputOf(path, this.readFile(physicalMacroInput(this.project.dir, path)));
  }

  /** Ensure every segment in the batch is backed by a SharedArrayBuffer (copied once per batch if not). */
  private envOf(batch: MacroBatch): { readonly envId: number; readonly shared: MacroBatch } {
    if (this.batch !== batch || this.shared === undefined) {
      const memo = new Map<AlignedBuffer8, AlignedBuffer8>();
      const tirs = new Map<ModuleKey, AlignedBuffer8>();
      for (const [k, b] of batch.moduleTirBackings) tirs.set(k, sharedBacking(b, memo));
      this.batch = batch;
      this.shared = { stdBind: batch.stdBind, programBacking: sharedBacking(batch.programBacking, memo), moduleTirBackings: tirs };
      this.envId++;
    }
    return { envId: this.envId, shared: this.shared };
  }

  private send(slot: Slot, message: MacroMessage): Promise<MacroReply | undefined> {
    const request: MacroRequest = { reqId: this.nextId++, message };
    const response = new Promise<MacroReply | undefined>((resolve, reject) => {
      slot.pending.set(request.reqId, { resolve, reject });
    });
    // Throw before publishing slot.init, even to callers in the same turn.
    try {
      slot.worker.postMessage(request);
    } catch (error) {
      // The worker may already have switched environments. Invalidate our
      // acknowledgement without disturbing other in-flight requests.
      if (slot.pending.delete(request.reqId)) {
        slot.envId = 0;
        slot.phase = "Starting";
      }
      throw error;
    }
    return response;
  }

  private async request(slot: Slot, envId: number, shared: MacroBatch, message: MacroMessage): Promise<MacroReply> {
    while (slot.phase !== "Ready" || slot.envId !== envId) {
      if (slot.phase === "Dead" || slot.phase === "Stopping") throw new Error("MacroWorker stopped");
      if (slot.init !== undefined) {
        await slot.init;
        continue;
      }
      slot.phase = "Initializing";
      slot.init = this.send(slot, {
        kind: "init", envId,
        stdBind: shared.stdBind, programBacking: shared.programBacking,
        moduleTirBackings: shared.moduleTirBackings,
        optionsByMacro: this.optionsByMacro,
        dirByMacro: this.dirByMacro,
        project: this.project,
        maxDepth: this.maxDepth,
      });
      try {
        await slot.init;
        // An exit can intervene between the acknowledgement and this continuation.
        if (slot.phase === "Initializing") {
          slot.envId = envId;
          slot.phase = "Ready";
        }
      } finally {
        slot.init = undefined;
      }
    }
    const reply = await this.send(slot, message);
    if (reply === undefined || reply.kind !== message.kind) throw new Error("[ICE] invalid MacroWorker reply");
    return reply;
  }

  async expand(batch: MacroBatch, tasks: readonly MacroExpandTask[]): Promise<readonly ExpandedModuleEnvelope[]> {
    if (tasks.length === 0) return [];
    const { envId, shared } = this.envOf(batch);
    const targetSlots = Math.min(this.limit, tasks.length);
    while (this.slots.length < targetSlots) this.start();
    const memo = new Map<AlignedBuffer8, AlignedBuffer8>();
    const out: ExpandedModuleEnvelope[] = new Array<ExpandedModuleEnvelope>(tasks.length);
    let next = 0;
    const drain = async (slot: Slot): Promise<void> => {
      while (next < tasks.length) {
        const i = next++;
        const t = tasks[i]!;
        out[i] = (await this.request(slot, envId, shared, {
          kind: "expand",
          envId,
          moduleKey: t.moduleKey,
          file: t.file,
          tirBacking: sharedBacking(t.tirBacking, memo),
        })) as ExpandedModuleEnvelope;
      }
    };
    await Promise.all(this.slots.slice(0, targetSlots).map(drain));
    return out;
  }

  async finalize(batch: MacroBatch, collections: readonly CollectionEntry[]): Promise<MacroFinalizeReply> {
    if (!this.hasFinalizers) return { kind: "finalize", ok: true, modules: [], inputs: [], assets: [] };
    const { envId, shared } = this.envOf(batch);
    if (this.slots.length === 0) this.start();
    return (await this.request(this.slots[0]!, envId, shared, {
      kind: "finalize",
      envId,
      collections,
    })) as MacroFinalizeReply;
  }

  async close(): Promise<void> {
    for (const slot of this.slots.slice()) this.stop(slot, new Error("MacroWorker pool closed"));
    this.batch = undefined;
    this.shared = undefined;
    await Promise.all(Array.from(this.stopping).map(async (slot) => {
      await slot.worker.terminate();
      slot.phase = "Dead";
      this.stopping.delete(slot);
    }));
  }
}

import type { DriverTask, FeTask } from "../workers/worker-tasks.ts";
import type { TirTask } from "../../fe/checker/protocol.ts";
import type { WorkerModuleTaskPayload } from "../../fe/worker/compile-module.ts";

type ModuleTask = Extract<DriverTask, { kind: "module" }>;
// DWARF columns index the current module’s UTF-8 bytes, even on a reused Worker.
type ModulePayload = Pick<ModuleTask, "moduleKey" | "sourceBytes" | "emissionKey">;
export type FrontendBatch = Pick<WorkerModuleTaskPayload, "programBacking" | "moduleTirBackings">;
type BatchInit = { kind: "fe"; env: FeTask["env"] } & FrontendBatch | Pick<TirTask, "kind" | "program"> | Omit<ModuleTask, keyof ModulePayload>;
type TaskDelta = { kind: "delta"; id: string; init?: BatchInit } & (
  { stage: "fe"; payload: Omit<WorkerModuleTaskPayload, keyof FrontendBatch> } |
  { stage: "tir"; payload: Pick<TirTask, "of" | "module"> } |
  { stage: "module"; payload: ModulePayload }
);

// One sender per physical Worker. Init travels with the first task so FIFO
// ordering suffices, even when the scheduler interleaves two batches.
export class BatchSender {
  private id: string | undefined;
  private stage: string | undefined;
  pack(task: DriverTask): TaskDelta | DriverTask {
    if (task.kind === "llvm") return task;
    const id = task.kind === "fe" ? task.envId : task.kind === "tir" ? task.program.id : task.build.id;
    const first = id !== this.id || task.kind !== this.stage;
    this.stage = task.kind;
    this.id = id;
    if (task.kind === "fe") {
      const { programBacking, moduleTirBackings, ...payload } = task.payload;
      const delta = { kind: "delta" as const, stage: "fe" as const, id, payload };
      return first ? { ...delta, init: { kind: "fe", env: task.env, programBacking, moduleTirBackings } } : delta;
    }
    if (task.kind === "tir") {
      const delta = { kind: "delta" as const, stage: "tir" as const, id, payload: { of: task.of, module: task.module } };
      return first ? { ...delta, init: { kind: "tir", program: task.program } } : delta;
    }
    const { moduleKey, sourceBytes, emissionKey, ...init } = task;
    const payload = { moduleKey, ...(sourceBytes ? { sourceBytes } : {}), ...(emissionKey ? { emissionKey } : {}) };
    const delta = { kind: "delta" as const, stage: "module" as const, id, payload };
    return first ? { ...delta, init } : delta;
  }
}

export class BatchReceiver {
  private id: string | undefined;
  private batch: BatchInit | undefined;
  unpack(task: TaskDelta | DriverTask): DriverTask {
    if (task.kind !== "delta") return task;
    if (task.init !== undefined) {
      this.id = task.id;
      this.batch = task.init;
    }
    const batch = this.batch;
    if (task.id !== this.id || batch === undefined) throw new Error("missing Worker batch");
    if (task.stage === "module" && batch.kind === "module") return { ...batch, ...task.payload };
    if (task.stage === "tir" && batch.kind === "tir") return { ...batch, ...task.payload };
    if (task.stage === "fe" && batch.kind === "fe") {
      return { kind: "fe", envId: task.id, env: batch.env, payload: { ...task.payload,
        programBacking: batch.programBacking, moduleTirBackings: batch.moduleTirBackings } };
    }
    throw new Error("Worker batch stage mismatch");
  }
}

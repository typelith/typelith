// What the client of the checker in this process hands to the threads that emit modules, and what they answer. The driver's task pool
// carries it on every host, so nothing here imports the native module.
import type { AlignedBuffer8, ModuleKey, Sha256Hex } from "../../hir/ids.ts";
import type { LithEmitTirModuleReq } from "../checker/snapshot-client.ts";

/** Where, in bytes of the module's text, and what */
export interface RawDiag { readonly pos: number; readonly end: number; readonly code: string; readonly message: string }
export interface SnapshotRef { readonly session: number; readonly snapshot: number; readonly project: number }
/** What all modules of a round have in common. A thread gets it once for each `id`. */
export interface TirProgram {
  readonly id: string;
  /** File → module key, of all files of the module graph */
  readonly moduleKeys: ReadonlyMap<string, ModuleKey>;
  readonly stdRoot: string;
  readonly macroDecorators: ReadonlySet<string>;
}
export interface TirTask {
  readonly kind: "tir";
  readonly program: TirProgram;
  readonly of: SnapshotRef;
  readonly module: Pick<LithEmitTirModuleReq, "file" | "moduleKey" | "role" | "allowTopLevelAwait" | "assets">;
}
/** `sourceHash`: of the text that the checker has. The types of `ltre`, a SharedArrayBuffer, are canonical, and `declHash` covers them. */
export type EmittedTir =
  | { readonly ok: false; readonly sourceHash: Sha256Hex; readonly diagnostics: readonly RawDiag[] }
  | { readonly ok: true; readonly sourceHash: Sha256Hex; readonly ltre: AlignedBuffer8; readonly externalDeps: readonly ModuleKey[]; readonly declHash: Sha256Hex };
/** An error is one of the compiler, a panic of the checker among them. */
export type TirReply = { readonly kind: "tir"; readonly emitted: EmittedTir } | { readonly kind: "tir-error"; readonly message: string };

/** The threads that emit modules */
export interface TirThreads {
  /** At most this many tasks are given at a time. */
  readonly count: number;
  newProgramId(): string;
  emit(task: TirTask, cost: number): Promise<TirReply>;
}

// The driver's host-provided code generation and JIT operations. Concrete handles
// and the LLVM/FFI implementation stay in the host.
import type { MachineSpec } from "./llvm-task.ts";

export interface TargetMachine { dispose(): void }
export interface Module {
  link(bytes: Uint8Array, name: string, bitcode?: boolean): void;
  verify(): void;
  setTarget(machine: TargetMachine): void;
  /** COFF: one any-comdat per externally visible definition, so lld-link /opt:ref drops dead code (packages/llvm). */
  comdatSections?(): void;
  runPasses(pipeline: string, machine: TargetMachine): void;
  emitObject(machine: TargetMachine): Uint8Array;
  extractInlinable(keep: ReadonlySet<string>, machine: TargetMachine, dependencies?: string[]): Uint8Array;
  dispose(): void;
}
export interface Llvm {
  hostTriple(): string;
  targetMachine(spec: MachineSpec): TargetMachine;
  parse(bytes: Uint8Array, name: string, bitcode?: boolean): Module;
  close(): void;
}

export interface ProgramEntries {
  readonly info: bigint;
  readonly init: bigint;
  readonly checkpoint: bigint;
  readonly report: bigint;
}
export interface ProgramWorker {
  postMessage(value: unknown): void;
  on(event: "message" | "error" | "exit", listener: (arg: unknown) => void): void;
  terminate(): Promise<number>;
}
/** A program loaded into this process. Close it once no thread runs its code any more. */
export interface LoadedProgram {
  readonly entries: ProgramEntries;
  close(): void;
}
export interface RemoteHotJit {
  beginBatch(base: bigint, size: bigint): void;
  defineAbsolute(name: string, address: bigint): void;
  addObject(bytes: Uint8Array): void;
  lookup(name: string): bigint;
  seal(): { address: bigint; size: bigint; protection: number; content: Uint8Array }[];
  dispose(): void;
}

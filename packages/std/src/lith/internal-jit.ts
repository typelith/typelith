import { runtimeSymbols as rtRuntimeSymbols, workerStartProgram, type PortToken, type Detached } from "lith:internal:runtime";
import { Worker, type WorkerOptions } from "./worker.js";
import { TypeError as RtTypeError } from "../values/errors.js";

/**
 * @internal (lith:internal:jit startProgramWorker): full 64-bit bigint addresses of a JIT-linked closed-world program's
 * lithprog_{info,init,checkpoint,report}; the Worker runs its main entry in its own isolate.
 */
export interface ProgramEntries {
  readonly info: bigint;
  readonly init: bigint;
  readonly checkpoint: bigint;
  readonly report: bigint;
}

const UINT64_END = 1n << 64n;

/**
 * Toolchain-private, not node:ffi: the address of this runtime's C-ABI symbol table (lith-abi RuntimeSymbols: every
 * `lithrt_*` entry and the layout guard by name), what a JIT links a closed-world program against. Full 64-bit bigint.
 */
export function runtimeSymbols(): bigint {
  return rtRuntimeSymbols();
}

function checkPointer(pointer: bigint, what: string): bigint {
  if (typeof pointer !== "bigint" || pointer < 0n || pointer >= UINT64_END) {
    throw new RtTypeError(what + ": the pointer must be a non-negative 64-bit bigint");
  }
  return pointer;
}

/**
 * Toolchain-private: a lith:worker Worker running, in its own isolate on its own thread, the main entry
 * of the closed-world program whose lithprog_{info,init,checkpoint,report} a JIT linked into this process.
 * Passes all four 64-bit addresses as full `bigint` (`u64`), never via 53-bit `number`.
 */
export function startProgramWorker(program: ProgramEntries, options?: WorkerOptions): Worker {
  const checked: ProgramEntries = {
    info: checkPointer(program.info, "lithprog_info"),
    init: checkPointer(program.init, "lithprog_init"),
    checkpoint: checkPointer(program.checkpoint, "lithprog_checkpoint"),
    report: checkPointer(program.report, "lithprog_report"),
  };
  return new Worker((port: PortToken, data: Detached) => workerStartProgram(
    checked.info, checked.init, checked.checkpoint, checked.report, 0, port, data), options);
}

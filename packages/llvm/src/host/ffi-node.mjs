// Node implementation of the host seam #ffi: `node:ffi` (Node 26, experimental; it prints an ExperimentalWarning).
export { dlopen, toBuffer, toString } from 'node:ffi';

export function runtimeSymbols() {
  throw new Error('runtimeSymbols is only available in the native lith runtime (the Node host runs macros in process)');
}

export function startProgramWorker() {
  throw new Error('startProgramWorker is only available in the native lith runtime (the Node host runs macros in process)');
}

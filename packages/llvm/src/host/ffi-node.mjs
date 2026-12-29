// Node implementation of the host seam #ffi: `node:ffi` (Node 26, experimental; it prints an ExperimentalWarning).
import { dlopen } from 'node:ffi';
export { dlopen };
export { toBuffer, toString } from 'node:ffi';

// Driver builds with a dynamically loaded runtime use the same UTF-16 validator
// as native lith. Standalone JS tests have no runtime library.
export function loadRegexValidator(path) {
  if (!path) return (pattern, flags) => { new globalThis.RegExp(pattern, flags); };
  const lib = dlopen(path, {
    lithrt_regex_validate: { arguments: ['pointer', 'u32', 'pointer', 'u32'], return: 'bool' },
  });
  return (pattern, flags) => {
    const p = Buffer.from(pattern, 'utf16le');
    const f = Buffer.from(flags, 'utf16le');
    if (!lib.functions.lithrt_regex_validate(p, pattern.length, f, flags.length)) {
      throw new SyntaxError('Invalid regular expression /' + pattern + '/' + flags);
    }
  };
}

export function runtimeSymbols() {
  throw new Error('runtimeSymbols is only available in the native lith runtime (the Node host runs macros in process)');
}

export function startProgramWorker() {
  throw new Error('startProgramWorker is only available in the native lith runtime (the Node host runs macros in process)');
}

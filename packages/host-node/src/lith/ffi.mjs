// lith:ffi on Node, for the Node reference of tests/trace (tools/corpus/reference.mjs): node:ffi, which lith:ffi follows
// (packages/std/src/lith/ffi.ts). Every public value of lith:ffi is mapped here.
//
//   dlopen(path, definitions)      node:ffi's dlopen (the same tables, the same { lib, functions }, the same TypeErrors)
//   dlopen<T>(path)                a Node-API addon: process.dlopen, its exports (lith compiles it)
//   DynamicLibrary, toString, toBuffer   node:ffi's
//   FfiCallback(definition, fn)    node:ffi's registerCallback on the process image; close() unregisters it
//
// What node:ffi cannot express fails loudly instead of running something else (./unmapped.mjs): `dlopen(..., { global: true })`
// (node:ffi loads RTLD_LOCAL and has no option for RTLD_GLOBAL) and `fromPointer` (node:ffi calls only named symbols). The
// reference run reports such a fixture: it is a lith-only program (a `@deviation` fixture, never compared with Node).
import { DynamicLibrary as NodeDynamicLibrary, dlopen as nodeDlopen, toBuffer, toString } from 'node:ffi';
import { realpathSync } from 'node:fs';
import { unmapped } from './unmapped.mjs';

export { toBuffer, toString };

function checkOptions(api, options) {
  if (options?.global === true) unmapped('lith:ffi', `${api} { global: true }`, 'node:ffi has no RTLD_GLOBAL');
}

export class DynamicLibrary extends NodeDynamicLibrary {
  constructor(path, options) {
    checkOptions('DynamicLibrary', options);
    super(path);
  }

  // dlopen's `lib` is node:ffi's own DynamicLibrary, as lith's dlopen returns its DynamicLibrary
  static [Symbol.hasInstance](value) {
    return value instanceof NodeDynamicLibrary;
  }
}

// The shim is instantiated per Node environment (including each Worker).
// Keep the native loader even for addons without the .node suffix.
const addons = new Map();

export function dlopen(path, definitions, options) {
  if (arguments.length === 1) {
    const canonical = realpathSync(path);
    if (addons.has(canonical)) return addons.get(canonical);
    const module = { exports: {} };
    process.dlopen(module, canonical);
    addons.set(canonical, module.exports);
    return module.exports;
  }
  checkOptions('dlopen', options);
  return nodeDlopen(path, definitions);
}

let processImage;

export class FfiCallback {
  #pointer;
  #open = true;

  constructor(definition, fn) {
    processImage ??= new NodeDynamicLibrary(null);
    this.#pointer = processImage.registerCallback(definition, fn);
  }

  get pointer() {
    return this.#pointer;
  }

  close() {
    if (!this.#open) return;
    this.#open = false;
    processImage.unregisterCallback(this.#pointer);
  }
}

export function fromPointer() {
  unmapped('lith:ffi', 'fromPointer', 'node:ffi calls only named symbols of an open library');
}

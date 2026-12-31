import { dlopen, toBuffer, toString } from "#ffi";
import type { DynamicLibrary, FfiDefinition, FfiFunctions } from "#ffi";
import { SEG_DWARF, SEG_EH_FRAME } from "../../compiler/src/emit/ir/m5-abi.gen.ts";
import { OutPtr } from "./capi.ts";

// The ORC remote shim's C API (liblith_orc_remote): a static table, one direct C call per function on lith.
const ORC_REMOTE_DEFS = {
  lith_orc_connect: { arguments: ["uint32", "uint32", "uint32"], return: "pointer" },
  lith_orc_begin_batch: { arguments: ["pointer", "uint64", "uint64"], return: "pointer" },
  lith_orc_define_absolute: { arguments: ["pointer", "string", "uint64"], return: "pointer" },
  lith_orc_add_object: { arguments: ["pointer", "buffer", "uint64"], return: "pointer" },
  lith_orc_lookup: { arguments: ["pointer", "string", "buffer"], return: "pointer" },
  lith_orc_seal: { arguments: ["pointer", "buffer", "uint64", "buffer"], return: "pointer" },
  lith_orc_dispose: { arguments: ["pointer"], return: "void" },
} as const satisfies { readonly [name: string]: FfiDefinition };

/** Flag in `RemoteSegment.protection` marking a relocated `.eh_frame` descriptor (matches `lith_abi::SEG_EH_FRAME`). */
export { SEG_EH_FRAME };

export interface RemoteSegment {
  address: bigint;
  size: bigint;
  protection: number;
  content: Uint8Array;
}

export class RemoteHotJit {
  private readonly lib: DynamicLibrary;
  private readonly orc: FfiFunctions<typeof ORC_REMOTE_DEFS>;
  private handle: bigint;

  /** `traces`: whether the executor gets the debug sections, from which it makes the stack traces of this code. */
  constructor(path: string, pageSize: number, traces: boolean) {
    const { lib, functions } = dlopen(path, ORC_REMOTE_DEFS);
    this.lib = lib;
    this.orc = functions;
    this.handle = functions.lith_orc_connect(pageSize, SEG_EH_FRAME, traces ? SEG_DWARF : 0);
    if (this.handle === 0n) {
      lib.close();
      throw new Error("invalid executor page size");
    }
  }

  /** The live handle (a disposed JIT throws). */
  private live(): bigint {
    if (this.handle === 0n) throw new Error("remote JIT disposed");
    return this.handle;
  }

  /** A shim call's result: 0n, or an error message the shim owns. */
  private check(error: bigint): void {
    if (error !== 0n) throw new Error(toString(error) ?? "remote JIT error");
  }

  beginBatch(base: bigint, size: bigint): void {
    this.check(this.orc.lith_orc_begin_batch(this.live(), base, size));
  }

  defineAbsolute(name: string, address: bigint): void {
    this.check(this.orc.lith_orc_define_absolute(this.live(), name, address));
  }

  addObject(bytes: Uint8Array): void {
    this.check(this.orc.lith_orc_add_object(this.live(), bytes, BigInt(bytes.length)));
  }

  lookup(name: string): bigint {
    const address = new OutPtr();
    this.check(this.orc.lith_orc_lookup(this.live(), name, address.view));
    return address.value;
  }

  seal(): RemoteSegment[] {
    const count = new OutPtr();
    this.check(this.orc.lith_orc_seal(this.live(), count.view, 0n, count.view));
    if (count.value === 0n) return [];
    const words = new Uint32Array(Number(count.value) * 10);
    this.check(this.orc.lith_orc_seal(this.live(), new Uint8Array(words.buffer), count.value, count.view));
    const word = (at: number): bigint => BigInt(words[at]!) | (BigInt(words[at+1]!) << 32n);
    const segments: RemoteSegment[] = [];
    for (let i = 0; i < words.length; i += 10) {
      const n = Number(word(i + 6));
      segments.push({ address: word(i), size: word(i + 2), protection: Number(word(i + 4)),
        content: n === 0 ? new Uint8Array(0) : toBuffer(word(i + 8), n, true) });
    }
    return segments;
  }

  dispose(): void {
    if (this.handle === 0n) return;
    this.orc.lith_orc_dispose(this.handle);
    this.handle = 0n;
    this.lib.close();
  }
}

const SESSION_DEFS = {
  lith_orc_acquire_session: { arguments: ["string"], return: "pointer" },
  lith_orc_release_session: { arguments: ["pointer"], return: "void" },
} as const satisfies { readonly [name: string]: FfiDefinition };

export function acquireDevSession(library: string, file: string): () => void {
  const { lib, functions } = dlopen(library, SESSION_DEFS);
  let lock = functions.lith_orc_acquire_session(file);
  if (lock === 0n) {
    lib.close();
    throw new Error("Cannot acquire dev session lock (another driver or inaccessible path): " + file);
  }
  return () => {
    if (lock === 0n) return; // the address may belong to another lock by now
    functions.lith_orc_release_session(lock);
    lock = 0n;
    lib.close();
  };
}

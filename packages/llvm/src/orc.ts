import {
  RUNTIME_SYMBOL_SIZE, RUNTIME_SYMBOLS_SIZE, OFF_RUNTIME_SYMBOL_NAME, OFF_RUNTIME_SYMBOL_NAME_LEN,
  OFF_RUNTIME_SYMBOL_ADDRESS, OFF_RUNTIME_SYMBOLS_COUNT, OFF_RUNTIME_SYMBOLS_ROWS, OFF_RUNTIME_SYMBOLS_PLATFORM,
} from "../../compiler/src/emit/ir/m5-abi.gen.ts";
import { dlopen, toBuffer, toString } from "#ffi";
import type { DynamicLibrary, FfiDefinition, FfiFunctions } from "#ffi";
import { OutPtr } from "./capi.ts";
import type { Ptr } from "./capi.ts";
import type { Llvm } from "./llvm.ts";

function readWord(view: DataView, offset: number): Ptr {
  return BigInt(view.getUint32(offset, true)) | (BigInt(view.getUint32(offset + 4, true)) << 32n);
}

function readRows(tableAddress: Ptr, out: Map<string, Ptr>, allowEmpty: boolean): Ptr {
  const header = toBuffer(tableAddress, RUNTIME_SYMBOLS_SIZE, true);
  const h = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const count = Number(readWord(h, OFF_RUNTIME_SYMBOLS_COUNT));
  if (!Number.isSafeInteger(count) || count < (allowEmpty ? 0 : 1) || count > 100000) throw new Error("invalid runtime symbol table");
  if (count > 0) {
    const bytes = toBuffer(readWord(h, OFF_RUNTIME_SYMBOLS_ROWS), count * RUNTIME_SYMBOL_SIZE, true);
    const rows = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const decoder = new TextDecoder();
    for (let k = 0; k < count; k++) {
      const at = k * RUNTIME_SYMBOL_SIZE;
      const length = Number(readWord(rows, at + OFF_RUNTIME_SYMBOL_NAME_LEN));
      const name = decoder.decode(toBuffer(readWord(rows, at + OFF_RUNTIME_SYMBOL_NAME), length, true));
      if (out.has(name)) throw new Error("duplicate runtime symbol " + name);
      out.set(name, readWord(rows, at + OFF_RUNTIME_SYMBOL_ADDRESS));
    }
  }
  return readWord(h, OFF_RUNTIME_SYMBOLS_PLATFORM);
}

/**
 * Decode this process's static C-ABI symbol table (`lith-abi` `RuntimeSymbols`, returned by `lithrt_runtime_symbols`):
 * every `lithrt_*` entry, `lithrt_main`, and the layout guard by name, then its `platform` half (the program
 * root's `lith_platform_symbols`: the archive's `lithapp_*` platform entries when this program hosts a JIT).
 */
export function readRuntimeSymbols(tableAddress: Ptr): Map<string, Ptr> {
  if (tableAddress === 0n) throw new Error("null runtime symbol table");
  const out = new Map<string, Ptr>();
  const platform = readRows(tableAddress, out, false);
  if (platform !== 0n && readRows(platform, out, true) !== 0n) throw new Error("nested platform symbol table");
  return out;
}

/** The `lithprog_{info,init,checkpoint,report}` 64-bit addresses of a program linked into the JIT. */
export interface ProgramEntries {
  readonly info: Ptr;
  readonly init: Ptr;
  readonly checkpoint: Ptr;
  readonly report: Ptr;
}

// The shim's C API (liblith_orc_remote) for a program in this process: a static table, one direct C call per function on lith.
const PROGRAM_DEFS = {
  lith_orc_connect: { arguments: ["uint32", "uint32", "uint32"], return: "pointer" },
  lith_orc_begin_local: { arguments: ["pointer", "uint64"], return: "pointer" },
  lith_orc_define_absolute: { arguments: ["pointer", "string", "uint64"], return: "pointer" },
  lith_orc_add_object: { arguments: ["pointer", "buffer", "uint64"], return: "pointer" },
  lith_orc_lookup: { arguments: ["pointer", "string", "buffer"], return: "pointer" },
  lith_orc_dispose: { arguments: ["pointer"], return: "void" },
} as const satisfies { readonly [name: string]: FfiDefinition };

/**
 * Bytes for all objects. The contents of one, with its GOT and stubs, take less than its file with the relocations; each has at most four
 * segments, which begin on a page (64 KiB at most). The constant is for zero-filled data, and mapping it costs nothing until it is used.
 */
const reservationOf = (objects: readonly { readonly bytes: Uint8Array }[]): number =>
  objects.reduce((n, o) => n + (Math.ceil(o.bytes.length / 0x10000) + 4) * 0x10000, 64 << 20);

/**
 * One program, linked into this process in one reservation of memory. Borrows a live Llvm. Dispose it before closing the library, and only
 * once no thread runs its code any more: the code lives as long as this, whoever holds an address from `lookup`.
 */
export class ProgramJit {
  private readonly llvm: Llvm;
  private readonly lib: DynamicLibrary;
  private readonly orc: FfiFunctions<typeof PROGRAM_DEFS>;
  private handle: Ptr;

  /** `library`: the path of the shim. It shares libLLVM with `llvm`, which has registered the target. */
  constructor(llvm: Llvm, library: string) {
    this.llvm = llvm;
    llvm.initTargets(llvm.hostTriple());
    const { lib, functions } = dlopen(library, PROGRAM_DEFS);
    this.lib = lib;
    this.orc = functions;
    this.handle = functions.lith_orc_connect(4096, 0, 0);
    llvm.borrow(1);
  }

  private live(): Ptr {
    if (this.handle === 0n) throw new Error("the program has been disposed");
    return this.handle;
  }

  /** A call's result: 0n, or an error message that the shim owns. */
  private check(error: Ptr, what: string): void {
    if (error !== 0n) throw new Error(`${what}: ${toString(error) ?? "unknown error"}`);
  }

  /** Links all objects of a closed program against these absolute symbols and those of the process. */
  load(symbols: ReadonlyMap<string, Ptr>, objects: readonly { readonly name: string; readonly bytes: Uint8Array }[]): void {
    const size = reservationOf(objects);
    if (size >= 2 ** 31) throw new Error(`the program is too large to be linked in memory: it would need ${Math.ceil(size / 2 ** 20)} MiB, the limit is 2047 MiB`);
    this.check(this.orc.lith_orc_begin_local(this.live(), BigInt(size)), "reserve the program");
    for (const [name, address] of symbols) this.check(this.orc.lith_orc_define_absolute(this.live(), name, address), "define " + name);
    for (const o of objects) this.check(this.orc.lith_orc_add_object(this.live(), o.bytes, BigInt(o.bytes.length)), "add " + o.name);
  }

  lookup(name: string): Ptr {
    const out = new OutPtr();
    this.check(this.orc.lith_orc_lookup(this.live(), name, out.view), "lookup " + name);
    return out.value;
  }

  /**
   * MacroWorker: link a closed-world program (every unit's object, prog_root's standard `emitProgRoot` included)
   * against this process's C-ABI symbol table (`lithrt_runtime_symbols`: runtime and platform entries) only, and return its four program
   * entries (`lithprog_{info,init,checkpoint,report}`). The code is read-only and shared by every Worker that runs it.
   */
  loadProgram(runtimeSymbolsAddress: Ptr, objects: readonly { readonly name: string; readonly bytes: Uint8Array }[]): ProgramEntries {
    this.load(readRuntimeSymbols(runtimeSymbolsAddress), objects);
    return {
      info: this.lookup("lithprog_info"),
      init: this.lookup("lithprog_init"),
      checkpoint: this.lookup("lithprog_checkpoint"),
      report: this.lookup("lithprog_report"),
    };
  }

  dispose(): void {
    if (this.handle === 0n) return;
    this.orc.lith_orc_dispose(this.handle);
    this.handle = 0n;
    this.lib.close();
    this.llvm.borrow(-1);
  }
}

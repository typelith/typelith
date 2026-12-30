import {
  RUNTIME_SYMBOL_SIZE, RUNTIME_SYMBOLS_SIZE, OFF_RUNTIME_SYMBOL_NAME, OFF_RUNTIME_SYMBOL_NAME_LEN,
  OFF_RUNTIME_SYMBOL_ADDRESS, OFF_RUNTIME_SYMBOLS_COUNT, OFF_RUNTIME_SYMBOLS_ROWS, OFF_RUNTIME_SYMBOLS_PLATFORM,
} from "../../compiler/src/emit/ir/m5-abi.gen.ts";
import { dlopen, toBuffer, toString } from "#ffi";
import type { Ptr } from "./capi.ts";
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

/**
 * The C functions that compiled code calls: LLVM writes these calls for copies, fills, comparisons and `frem`. A program library
 * takes them through its slots like the runtime's entries and links only if each of its calls is here or in the runtime's table,
 * so a new one fails there by name. Each has the DLL that exports it on Windows; `__chkstk` is what code for Windows calls before
 * a large stack frame.
 */
const C_CALLS: ReadonlyMap<string, string> = new Map([
  ...["memcpy", "memmove", "memset", "memcmp", "bcmp", "strlen", "fmod"].map(name => [name, "ucrtbase.dll"] as const),
  ["__chkstk", "ntdll.dll"],
]);
/** Where a C function is looked up. The empty name is the process itself, with everything it was linked with. macOS refuses that
 * name, and its one system library has them all. */
const cLibrary = (platform: string, windows: string): string =>
  platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : platform === "win32" ? windows : "";

/** What a program library may call in the process that loads it. */
export function hostNames(runtimeSymbolsAddress: Ptr): Set<string> {
  return new Set([...readRuntimeSymbols(runtimeSymbolsAddress).keys(), ...C_CALLS.keys()]);
}

/** The `lithprog_{info,init,checkpoint,report}` 64-bit addresses of a program loaded into this process. */
export interface ProgramEntries {
  readonly info: Ptr;
  readonly init: Ptr;
  readonly checkpoint: Ptr;
  readonly report: Ptr;
}

/**
 * A program library (driver/toolchain/program-library.ts) in this process. Close it only once no thread runs its code any more: the
 * code is gone then, whoever holds an address of an entry.
 */
export interface LoadedProgram {
  readonly entries: ProgramEntries;
  close(): void;
}

/** Loads the library and fills its slots with the addresses this process has for the names, before anything of it runs. */
export function loadProgramLibrary(path: string, runtimeSymbolsAddress: Ptr, platform: string): LoadedProgram {
  const table = readRuntimeSymbols(runtimeSymbolsAddress);
  const { lib } = dlopen(path, {});
  // One on Linux and macOS
  const opened = new Map(Array.from(new Set(Array.from(C_CALLS.values(), windows => cLibrary(platform, windows))),
    from => [from, dlopen(from, {}).lib] as const));
  const cFunction = (name: string) => {
    const windows = C_CALLS.get(name);
    return windows === undefined ? undefined : opened.get(cLibrary(platform, windows))!.getSymbol(name);
  };
  try {
    const count = toBuffer(lib.getSymbol("lith_slot_count"), 8, true);
    const slotCount = Number(readWord(new DataView(count.buffer, count.byteOffset, count.byteLength), 0));
    const bytes = toBuffer(lib.getSymbol("lith_slots"), slotCount * 8, false);
    const slots = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = lib.getSymbol("lith_imports");
    for (let i = 0; ; i++) {
      const name = toString(at)!;
      if (name === "") {
        if (i < slotCount) throw new Error("the program library names fewer functions than it has slots");
        break;
      }
      const address = table.get(name) ?? cFunction(name);
      if (address === undefined) throw new Error(`the program library needs ${name}, which this runtime does not have`);
      if (i < slotCount) {
        slots.setUint32(i * 8, Number(address & 0xffffffffn), true);
        slots.setUint32(i * 8 + 4, Number(address >> 32n), true);
      }
      at += BigInt(name.length + 1);
    }
    return {
      entries: {
        info: lib.getSymbol("lithprog_info"),
        init: lib.getSymbol("lithprog_init"),
        checkpoint: lib.getSymbol("lithprog_checkpoint"),
        report: lib.getSymbol("lithprog_report"),
      },
      close: () => lib.close(),
    };
  } catch (e) {
    lib.close();
    throw e;
  } finally {
    for (const c of opened.values()) c.close();
  }
}

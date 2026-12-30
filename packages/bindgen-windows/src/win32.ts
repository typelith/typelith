// @typelith/bindgen-windows/win32: the marshalling the Win32 halves of `@lapisui/*` share (`lith bindgen winmd` of
// Win32Metadata emits lith:ffi P/Invoke bindings; a struct field that points somewhere needs native memory with a stable
// address, which a TS buffer never has outside one call). Everything here is plain Win32 through ./gen/windows.gen.ts
// (bindgen of Windows.Win32.winmd, roots in ../bindgen/windows/win32.roots): UTF-16 strings, GlobalAlloc blocks, pointer-sized
// fields, GUIDs and the calling thread's last error.
//
//   const block = NativeBlock.of(wide("target"));     // GlobalAlloc(GMEM_FIXED): a stable address
//   writePointer(cred, CREDENTIALW.fields.TargetName.offset, block.address);
//   …; block.free();
//
// Last error: read it right after the failing call (`lastError()`), before any other Win32 call; the runtime between
// the two makes none on the success paths used here, but a later Win32 call can overwrite it.
import { toBuffer } from "lith:ffi";
import { GMEM_ZEROINIT, GetLastError, GetModuleFileNameW, GlobalAlloc, GlobalFree, lstrlenW } from "./gen/windows.gen.js";

/** `text` as NUL-terminated UTF-16LE (a `PCWSTR` argument for the duration of one call). */
export function wide(text: string): Uint8Array {
  const out = new Uint8Array((text.length + 1) * 2);
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    out[i * 2] = unit & 0xff;
    out[i * 2 + 1] = unit >> 8;
  }
  return out;
}

/** UTF-16LE code units (no terminator) as a string. */
export function fromWide(bytes: Uint8Array, units: number = bytes.length >> 1): string {
  let text = "";
  for (let i = 0; i < units; i++) text += String.fromCharCode(bytes[i * 2]! | (bytes[i * 2 + 1]! << 8));
  return text;
}

/** The NUL-terminated UTF-16 string at `pointer` (null for the null pointer). */
export function readWide(pointer: bigint): string | null {
  if (pointer === 0n) return null;
  const units = lstrlenW(pointer);
  return fromWide(toBuffer(pointer, units * 2), units);
}

/** The NUL-terminated UTF-16 string in `bytes` at `offset`, at most `maxUnits` code units (a fixed `WCHAR[n]` field). */
export function readWideField(bytes: Uint8Array, offset: number, maxUnits: number): string {
  let units = 0;
  while (units < maxUnits && (bytes[offset + units * 2]! | bytes[offset + units * 2 + 1]!) !== 0) units++;
  return fromWide(bytes.subarray(offset, offset + units * 2), units);
}

/** Writes `text` into a fixed `WCHAR[maxUnits]` field, truncated so the terminator fits. */
export function writeWideField(bytes: Uint8Array, offset: number, maxUnits: number, text: string): void {
  let units = Math.min(text.length, maxUnits - 1);
  const last = text.charCodeAt(units - 1);
  if (units < text.length && last >= 0xd800 && last < 0xdc00) units--; // never half a surrogate pair
  for (let i = 0; i < maxUnits; i++) {
    const unit = i < units ? text.charCodeAt(i) : 0;
    bytes[offset + i * 2] = unit & 0xff;
    bytes[offset + i * 2 + 1] = unit >> 8;
  }
}

function checkRange(bytes: Uint8Array, offset: number, size: number): void {
  if (!Number.isInteger(offset) || offset < 0 || offset + size > bytes.length) {
    throw new RangeError(`win32: offset ${offset} out of bounds for ${size}-byte access on length ${bytes.length}`);
  }
}

export function readU32(bytes: Uint8Array, offset: number): number {
  checkRange(bytes, offset, 4);
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;
}

export function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  checkRange(bytes, offset, 4);
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

export function readI32(bytes: Uint8Array, offset: number): number {
  return readU32(bytes, offset) | 0;
}

/** A pointer-sized (x64 / arm64: 8-byte little-endian) field. */
export function readPointer(bytes: Uint8Array, offset: number): bigint {
  checkRange(bytes, offset, 8);
  return (BigInt(readU32(bytes, offset + 4)) << 32n) | BigInt(readU32(bytes, offset));
}

export function writePointer(bytes: Uint8Array, offset: number, value: bigint): void {
  checkRange(bytes, offset, 8);
  writeU32(bytes, offset, Number(value & 0xffffffffn));
  writeU32(bytes, offset + 4, Number((value >> 32n) & 0xffffffffn));
}

/** `GetLastError()` of the calling thread. */
export function lastError(): number {
  return GetLastError();
}

/** A fixed GlobalAlloc block (GMEM_FIXED | GMEM_ZEROINIT): its address is stable until `free()`. */
export class NativeBlock {
  readonly address: bigint;
  readonly size: number;
  #freed = false;

  private constructor(address: bigint, size: number) {
    this.address = address;
    this.size = size;
  }

  /** `size` zeroed bytes; throws when the allocation fails. */
  static alloc(size: number): NativeBlock {
    const address = GlobalAlloc(GMEM_ZEROINIT, Math.max(size, 1));
    if (address === 0n) throw new Error("GlobalAlloc(" + String(size) + ") failed: error " + String(lastError()));
    return new NativeBlock(address, size);
  }

  /** A block holding a copy of `bytes`. */
  static of(bytes: Uint8Array): NativeBlock {
    const block = NativeBlock.alloc(bytes.length);
    block.view().set(bytes);
    return block;
  }

  /** A live, writable view of the block (valid until `free()`). */
  view(): Uint8Array {
    if (this.#freed) throw new Error("NativeBlock: used after free");
    return toBuffer(this.address, this.size, false);
  }

  free(): void {
    if (this.#freed) return;
    this.#freed = true;
    GlobalFree(this.address);
  }
}

/** A GUID's 16 bytes from its registry form "{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}" (Data1–3 little-endian). */
export function guid(text: string): Uint8Array {
  const hex = text.replace(/[{}-]/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new TypeError("guid: not a GUID: " + text);
  const byte = (i: number): number => parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const out = new Uint8Array(16);
  const order = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
  for (let i = 0; i < 16; i++) out[i] = byte(order[i]!);
  return out;
}

/** The low 16 bits of a WPARAM / LPARAM. */
export function loWord(value: bigint): number {
  return Number(value & 0xffffn);
}

/** Bits 16–31 of a WPARAM / LPARAM. */
export function hiWord(value: bigint): number {
  return Number((value >> 16n) & 0xffffn);
}

/** A signed 16-bit coordinate (GET_X_LPARAM / GET_Y_LPARAM). */
export function signedWord(word: number): number {
  return word >= 0x8000 ? word - 0x10000 : word;
}

/** The running executable's file name without its directory and `.exe` (GetModuleFileNameW(NULL)). */
export function executableName(): string {
  const units = 32768;
  const buffer = new Uint8Array(units * 2);
  const length = GetModuleFileNameW(0n, buffer, units);
  if (length === 0) throw new Error("GetModuleFileNameW failed: error " + String(lastError()));
  const path = fromWide(buffer, length);
  const base = path.slice(path.lastIndexOf("\\") + 1);
  return base.toLowerCase().endsWith(".exe") ? base.slice(0, -4) : base;
}

/** One Win32 invocation owns every pointer stored in its argument structs. */
export class NativeArena {
  readonly #blocks: NativeBlock[] = [];

  private keep(block: NativeBlock): NativeBlock {
    this.#blocks.push(block);
    return block;
  }
  bytes(value: Uint8Array): NativeBlock { return this.keep(NativeBlock.of(value)); }
  text(value: string): NativeBlock { return this.bytes(wide(value)); }
  array(layout: { readonly size: number }, count: number): NativeBlock {
    return this.keep(NativeBlock.alloc(layout.size * count));
  }
  struct<F>(layout: { readonly size: number; readonly fields: F }, write: (bytes: Uint8Array, fields: F) => void): Uint8Array {
    const bytes = new Uint8Array(layout.size);
    write(bytes, layout.fields);
    return bytes;
  }
  free(): void {
    while (this.#blocks.length) this.#blocks.pop()!.free();
  }
}

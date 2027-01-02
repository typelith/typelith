// CoreFoundation for the macOS hosts that call C: values are addresses, and what a Create or Copy gives is released by `using`.
import { dlopen, toBuffer } from "lith:ffi";
import { PlatformError } from "@typelith/bindgen-runtime/transport";
import { ownBytes, type Bytes } from "@typelith/bindgen-runtime/bytes";

const { lib, functions: cf } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
  CFRelease: { arguments: ["pointer"], return: "void" },
  CFGetTypeID: { arguments: ["pointer"], return: "uint64" },
  CFArrayGetCount: { arguments: ["pointer"], return: "int64" },
  CFArrayGetValueAtIndex: { arguments: ["pointer", "int64"], return: "pointer" },
  CFDictionaryGetValue: { arguments: ["pointer", "pointer"], return: "pointer" },
  CFBooleanGetTypeID: { arguments: [], return: "uint64" },
  CFBooleanGetValue: { arguments: ["pointer"], return: "uint8" },
  CFNumberGetTypeID: { arguments: [], return: "uint64" },
  CFNumberGetValue: { arguments: ["pointer", "int64", "pointer"], return: "uint8" },
  CFStringGetTypeID: { arguments: [], return: "uint64" },
  CFBundleGetMainBundle: { arguments: [], return: "pointer" },
  CFBundleGetIdentifier: { arguments: ["pointer"], return: "pointer" },
  CFStringGetLength: { arguments: ["pointer"], return: "int64" },
  CFStringGetCString: { arguments: ["pointer", "pointer", "int64", "uint32"], return: "uint8" },
  CFStringCreateWithCharacters: { arguments: ["pointer", "pointer", "int64"], return: "pointer" },
  CFDictionaryCreateMutable: { arguments: ["pointer", "int64", "pointer", "pointer"], return: "pointer" },
  CFDictionarySetValue: { arguments: ["pointer", "pointer", "pointer"], return: "void" },
  CFArrayCreate: { arguments: ["pointer", "pointer", "int64", "pointer"], return: "pointer" },
  CFDataCreateMutable: { arguments: ["pointer", "int64"], return: "pointer" },
  CFDataAppendBytes: { arguments: ["pointer", "pointer", "int64"], return: "void" },
  CFDataGetMutableBytePtr: { arguments: ["pointer"], return: "pointer" },
  CFDataGetBytePtr: { arguments: ["pointer"], return: "pointer" },
  CFDataGetLength: { arguments: ["pointer"], return: "int64" },
});

const utf8 = 0x08000100;
export const release = cf.CFRelease;
export const set = cf.CFDictionarySetValue;

function required(ref: bigint, operation = "CoreFoundation"): bigint {
  if (ref === 0n) throw new PlatformError("INTERNAL", operation + " returned null");
  return ref;
}

/** Only Create and Copy results are owned. Values from Get borrow their container. */
export function owned(value: bigint, operation: string): Disposable & { readonly value: bigint } {
  required(value, operation);
  return { value, [Symbol.dispose]() { release(value); } };
}

export function pointer(out: Uint8Array): bigint {
  return required(new DataView(out.buffer, out.byteOffset, out.byteLength).getBigUint64(0, true));
}

/** Exported CF constants are pointers stored at the symbol address. */
export function constant(address: bigint): bigint { return pointer(toBuffer(address, 8)); }
export const yes = constant(lib.getSymbol("kCFBooleanTrue"));

export function cfString(text: string) {
  // Pass the code units directly so a leading U+FEFF stays part of the string.
  const units = new Uint16Array(text.length);
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
  return owned(cf.CFStringCreateWithCharacters(0n, units, units.length), "CFStringCreateWithCharacters");
}

function readString(value: bigint): string {
  // Three UTF-8 bytes per UTF-16 unit at most. A NUL can be part of the string.
  const length = Number(cf.CFStringGetLength(value));
  const bytes = new Uint8Array(3 * length + 1);
  if (!cf.CFStringGetCString(value, bytes, bytes.length, utf8)) throw new PlatformError("INTERNAL", "cannot read CFString");
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).slice(0, length);
}

export function bundleId(): string | undefined {
  const bundle = cf.CFBundleGetMainBundle();
  const id = bundle ? cf.CFBundleGetIdentifier(bundle) : 0n;
  return id ? readString(id) : undefined;
}

export function count(array: bigint): number { return Number(cf.CFArrayGetCount(array)); }
export function item(array: bigint, index: number): bigint { return cf.CFArrayGetValueAtIndex(array, index); }
export function lookup(dictionary: bigint, key: bigint): bigint { return cf.CFDictionaryGetValue(dictionary, key); }

function field(dictionary: bigint, name: string, type: bigint): bigint {
  using key = cfString(name);
  const value = lookup(dictionary, key.value);
  if (value !== 0n && cf.CFGetTypeID(value) !== type) throw new PlatformError("INTERNAL", "unexpected type for " + name);
  return value;
}

export function text(dictionary: bigint, name: string): string | null {
  const value = field(dictionary, name, cf.CFStringGetTypeID());
  return value === 0n ? null : readString(value);
}

export function integer(dictionary: bigint, name: string): number | null {
  const value = field(dictionary, name, cf.CFNumberGetTypeID());
  if (value === 0n) return null;
  const out = new Int32Array(1);
  if (!cf.CFNumberGetValue(value, 3, out)) throw new PlatformError("INTERNAL", "cannot read " + name); // kCFNumberSInt32Type
  return out[0]!;
}

export function flag(dictionary: bigint, name: string): boolean | null {
  const value = field(dictionary, name, cf.CFBooleanGetTypeID());
  return value === 0n ? null : cf.CFBooleanGetValue(value) !== 0;
}

/** The dictionary retains its keys and values. Release each create reference as soon as it does. */
export function dictionary(): bigint {
  return required(cf.CFDictionaryCreateMutable(0n, 0, lib.getSymbol("kCFTypeDictionaryKeyCallBacks"),
    lib.getSymbol("kCFTypeDictionaryValueCallBacks")));
}

export function setString(dict: bigint, key: bigint, value: string): void {
  using ref = cfString(value);
  set(dict, key, ref.value);
}

export function setList(dict: bigint, key: bigint, item: bigint): void {
  const values = new Uint8Array(8);
  new DataView(values.buffer).setBigUint64(0, required(item), true);
  using list = owned(cf.CFArrayCreate(0n, values, 1, lib.getSymbol("kCFTypeArrayCallBacks")), "CFArrayCreate");
  set(dict, key, list.value);
}

export function copyData(data: bigint): Bytes {
  const length = Number(cf.CFDataGetLength(data));
  return length === 0 ? new Uint8Array(0) : ownBytes(toBuffer(required(cf.CFDataGetBytePtr(data)), length));
}

/** CFData must own its storage across FFI calls. The caller's view is pinned only during AppendBytes. */
export function withData<T>(bytes: Uint8Array, use: (data: bigint) => T): T {
  using data = owned(cf.CFDataCreateMutable(0n, bytes.length), "CFDataCreateMutable");
  if (bytes.length) cf.CFDataAppendBytes(data.value, bytes, bytes.length);
  try { return use(data.value); }
  finally {
    if (bytes.length) toBuffer(required(cf.CFDataGetMutableBytePtr(data.value)), bytes.length, false).fill(0);
  }
}

import { codec as codecMacro, decode as decodeMacro, encode as encodeMacro, safeDecode as safeDecodeMacro } from "../../macros/serde.js" with { type: "macro" };
import { objectExtKeys, objectExtGet } from "lith:internal:runtime";
import { __rt_iterToArray } from "../collections/iter.js";
import { JsonStringWriter, JsonTapeReader } from "./serde-json.js";
import { readDynamic, writeDynamic } from "./serde-dynamic.js";
import { inputText as text, rethrowAt, TAG_ARRAY, TAG_BOOL, TAG_BYTES, TAG_INT, TAG_MAP, TAG_NULL, TAG_NUMBER, TAG_STRING, FieldTable, SerdeError, failSerde, readNumeric, type SerdeReader, type SerdeWriter, type TokenReader } from "./serde-cursor.js";
import { dotenvReader, json5Reader, type DotenvReader } from "./serde-text.js";
import { cborReader, cborWriter, type CborByteReader, type CborByteWriter } from "./serde-cbor.js";
import { tomlReader, tomlWriter, yamlReader, type TomlWriter } from "./serde-config.js";

export interface DecodeFormat<In> {
  reader(input: In): SerdeReader;
}
export interface Format<In, Out = In> extends DecodeFormat<In> {
  writer(): SerdeWriter<Out>;
}
export type TextInput = string | Uint8Array;
class Json {
  static reader(input: TextInput): JsonTapeReader { return new JsonTapeReader(text(input), true); }
  static writer(): JsonStringWriter { return new JsonStringWriter(); }
}
class Json5 {
  static reader(input: TextInput): TokenReader { return json5Reader(text(input)); }
  static writer(): JsonStringWriter { return new JsonStringWriter(false); }
}
class Cbor {
  static reader(input: Uint8Array): CborByteReader { return cborReader(input); }
  static writer(): CborByteWriter { return cborWriter(); }
}
class Toml {
  static reader(input: TextInput): TokenReader { return tomlReader(text(input)); }
  static writer(): TomlWriter { return tomlWriter(); }
}
class Yaml {
  static reader(input: TextInput): TokenReader { return yamlReader(text(input)); }
}
class Dotenv {
  static reader(input: TextInput): DotenvReader { return dotenvReader(text(input)); }
}

export const json: Format<TextInput, string> = Json;
export const json5: Format<TextInput, string> = Json5;
export const cbor: Format<Uint8Array> = Cbor;
export const toml: Format<TextInput, string> = Toml;
export const yaml: DecodeFormat<TextInput> = Yaml;
export const dotenv: DecodeFormat<TextInput> = Dotenv;

export interface FieldCodec<Val, Wire> {
  readonly fromWire: (wire: Wire) => Val;
  readonly toWire?: (val: Val) => Wire;
}
export type NamingCase = "snake_case" | "kebab-case" | "camelCase" | "PascalCase" | "SCREAMING_SNAKE_CASE";
export interface CodecOptions<T> {
  readonly renameAll?: NamingCase;
  readonly rename?: { readonly [K in keyof T]?: string };
  readonly defaults?: { readonly [K in keyof T]?: T[K] };
  readonly skip?: readonly (keyof T)[];
  readonly unknownFields?: "preserve" | "ignore" | "deny";
  readonly with?: { readonly [K in keyof T]?: { readonly fromWire: (w: never) => T[K]; readonly toWire?: (v: T[K]) => unknown } };
}
export type SafeResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: SerdeError };
export interface Decoder<T, In> {
  decode(input: In): T;
  safeDecode(input: In): SafeResult<T>;
}
export interface Codec<T, In, Out = In> extends Decoder<T, In> { encode(value: T): Out; }

// TypeScript does not partially infer type arguments. Keep the two wire
// families distinct when callers specify only the application type T.
export function decode<T>(format: DecodeFormat<Uint8Array>, input: Uint8Array, options?: CodecOptions<T>): T;
export function decode<T, In = TextInput>(format: DecodeFormat<In>, input: In, options?: CodecOptions<T>): T;
export function decode<T, In = TextInput>(format: DecodeFormat<In>, input: In, options?: unknown): T {
  return decodeMacro(format, input, options) as T;
}
export function safeDecode<T>(format: DecodeFormat<Uint8Array>, input: Uint8Array, options?: CodecOptions<T>): SafeResult<T>;
export function safeDecode<T, In = TextInput>(format: DecodeFormat<In>, input: In, options?: CodecOptions<T>): SafeResult<T>;
export function safeDecode<T, In = TextInput>(format: DecodeFormat<In>, input: In, options?: unknown): SafeResult<T> {
  return safeDecodeMacro(format, input, options) as SafeResult<T>;
}
export function encode<T>(format: Format<Uint8Array, Uint8Array>, value: T, options?: CodecOptions<T>): Uint8Array;
export function encode<T, In = TextInput, Out = string>(format: Format<In, Out>, value: T, options?: CodecOptions<T>): Out;
export function encode<T>(format: Format<unknown, unknown>, value: T, options?: unknown): unknown {
  return encodeMacro(format, value, options);
}
export function codec<T>(format: Format<Uint8Array, Uint8Array>, options?: CodecOptions<T>): Codec<T, Uint8Array>;
export function codec<T, In = TextInput, Out = string>(format: Format<In, Out>, options?: CodecOptions<T>): Codec<T, In, Out>;
export function codec<T, In = TextInput>(format: DecodeFormat<In>, options?: CodecOptions<T>): Decoder<T, In>;
export function codec<T>(format: DecodeFormat<unknown>, options?: unknown): Decoder<T, unknown> {
  return codecMacro(format, options) as Decoder<T, unknown>;
}

/** @internal */
export function __safe(run: () => unknown): SafeResult<unknown> {
  try { return { ok: true, value: run() }; }
  catch (e) { return { ok: false, error: e instanceof SerdeError ? e : new SerdeError("$", String(e), 0) }; }
}
/** @internal */
export function __keyError(key: string, expected: string, offset: number): never {
  return failSerde("$." + key, expected, offset);
}

// These helpers implement the dynamic extension values of an otherwise
// statically known object. They never inspect the target type.
export function __any(input: unknown): unknown { return readDynamic(input as SerdeReader); }

// A scalar compared with a literal arm of a union.
export function __scalar(input: unknown): unknown {
  const r = input as SerdeReader;
  const tag = r.tag();
  if (tag === TAG_INT) return readNumeric(r);
  if (tag === TAG_NULL) return r.readNull();
  if (tag === TAG_BOOL) return r.readBool();
  if (tag === TAG_NUMBER) return r.readFloat(64);
  if (tag === TAG_STRING) return r.readString();
  return failSerde("$", "scalar", r.saveMark());
}

export function __url(text: string): URL {
  try { return new URL(text); }
  catch { return failSerde("$", "URL", 0); }
}
export function __set(values: unknown[]): Set<unknown> { return new Set(values); }
export function __values(iterable: unknown): unknown[] { return __rt_iterToArray(iterable); }
export function __map(): Map<string, unknown> { return new Map<string, unknown>(); }
export function __keys(value: unknown): string[] { return Object.keys(value as Record<string, unknown>); }
export function __prop(value: unknown, key: string): unknown { return (value as Record<string, unknown>)[key]; }
export function __writeAny(output: unknown, value: unknown): void { writeDynamic(output as SerdeWriter<unknown>, value); }
export function __tagOf(v: unknown): number {
  if (v === null) return TAG_NULL;
  if (typeof v === "boolean") return TAG_BOOL;
  if (typeof v === "number") return TAG_NUMBER;
  if (typeof v === "bigint") return TAG_INT;
  if (typeof v === "string") return TAG_STRING;
  if (Array.isArray(v)) return TAG_ARRAY;
  // undefined, functions and symbols match no wire arm: tag 0 reaches the caller's "type tag" failure.
  return typeof v === "object" ? TAG_MAP : 0;
}

// `reserved` holds the declared names, then the wire names that differ from them. A declared name is that member, written as
// itself. A dynamic key spelled like a member's wire name has no place left in the text: dropping it would lose its value.
function isMember(reserved: FieldTable, declared: number, key: string): boolean {
  const at = reserved.find(key);
  if (at >= declared) __keyError(key, "non-conflicting extension key", 0);
  return at >= 0;
}
// Only true extension values are dynamic. A dictionary can also carry declared properties.
export function __extras(value: unknown, reserved: FieldTable, declared: number): string[] | undefined {
  const keys = objectExtKeys(value) as string[] | undefined;
  if (keys === undefined) return undefined;
  let n = 0;
  for (const key of keys) if (!isMember(reserved, declared, key)) keys[n++] = key;
  keys.length = n;
  return keys;
}
export function __writeExtras(output: unknown, value: unknown, keys: string[] | undefined): void {
  if (keys === undefined) return;
  const w = output as SerdeWriter<unknown>;
  for (const key of keys) {
    w.writeKey(key);
    writeDynamic(w, objectExtGet(value, key), key);
  }
}
export function __fieldError(cause: unknown, fields: FieldTable, id: number, count: number, offset: number): never {
  // Unknown and reserved keys already have their own diagnostics.
  if (id < 0 || id >= count) throw cause;
  return rethrowAt(cause, "$." + fields.names[id]!, offset);
}
export function __indexError(cause: unknown, index: number, offset: number): never {
  return rethrowAt(cause, "$[" + index + "]", offset);
}
// Every own enumerable key outside the declared names, in Object.keys order. A value can keep such a key in a
// Shape slot (a wider static type) as well as in the ext table, so a writer must not read the ext table alone.
export function __dynamicKeys(value: unknown, reserved: FieldTable, declared: number, dropUndefined: boolean): string[] {
  const record = value as Record<string, unknown>;
  const out: string[] = [];
  for (const key of Object.keys(record)) {
    if (isMember(reserved, declared, key)) continue;
    if (dropUndefined && record[key] === undefined) continue;
    out.push(key);
  }
  return out;
}

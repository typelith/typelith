import { hexValue } from "../text/hex.js";
import { HEX_DIGITS_LOWER as HEX } from "../values/util.js";
// Uint8Array to / from base64 and hex (ECMA-262 2026 §23.3 "Uint8Array" objects, the TC39 arraybuffer-base64 proposal):
// Uint8Array.fromBase64 / fromHex and Uint8Array.prototype.toBase64 / setFromBase64 / toHex / setFromHex.
// - A full chunk that fills the destination ends the decode before validating any suffix.
//   See tests/trace/own/uint8-base64-early-stop.ts. The native decoder also returns bytes preceding a syntax error.
// - Options are read in the spec's order (alphabet, then lastChunkHandling or omitPadding); a value that is not exactly
//   one of the listed strings is a TypeError, never coerced.
// - Error messages are V8's wording where V8 is clear; programs compare the error type, not the text.
// - The native decoder transfers its exact-length buffer. Only setFromBase64 copies into an existing view.

import { bytes, is, str } from "lith:internal:core";
import { type Bytes } from "lith:internal:runtime";
import { SyntaxError, TypeError } from "../values/errors.js";
import { __isPrimitive, __rt_truthy } from "../values/core.js";
import { requireBuffer, typedState, type TypedArrayState } from "../collections/dataview.js";
import { K_U8, copyOfBytes } from "./buffer-codec.js";
import { Encoding } from "lith:internal:system";
import { Uint8Array as RtUint8Array } from "./buffer.js";

const MAX_LENGTH = 9007199254740991;

const LAST_LOOSE = 0;
const LAST_STRICT = 1;
const LAST_STOP = 2;

// The receiver of the prototype methods: a Uint8Array (ValidateUint8Array) whose buffer is not detached
// (GetUint8ArrayBytes / the out-of-bounds check of setFromBase64 / setFromHex).
function requireUint8(receiver: unknown, method: string): TypedArrayState {
  const state = typedState(receiver);
  if (state === null || state.kind !== K_U8) throw new TypeError("Method Uint8Array.prototype." + method + " called on incompatible receiver");
  return state;
}
function requireAttached(state: TypedArrayState, method: string): void {
  if (bytes.isDetached(state.token)) {
    throw new TypeError("Cannot perform Uint8Array.prototype." + method + " on a detached or out-of-bounds ArrayBuffer");
  }
}

function requireString(value: unknown): string {
  if (!is.string(value)) throw new TypeError("input argument must be a string");
  return value as string;
}

// GetOptionsObject: undefined is the empty options, any other primitive (null included) a TypeError.
function optionsOf(options: unknown): boolean {
  if (is.undefined(options)) return false;
  if (__isPrimitive(options)) throw new TypeError("options must be an object");
  return true;
}
function alphabetOf(options: unknown, present: boolean): boolean {
  if (!present) return false;
  const value = (options as { alphabet?: unknown }).alphabet;
  if (is.undefined(value)) return false;
  if (value === "base64") return false;
  if (value === "base64url") return true;
  throw new TypeError("alphabet option must be \"base64\" or \"base64url\"");
}
function lastChunkOf(options: unknown, present: boolean): number {
  if (!present) return LAST_LOOSE;
  const value = (options as { lastChunkHandling?: unknown }).lastChunkHandling;
  if (is.undefined(value) || value === "loose") return LAST_LOOSE;
  if (value === "strict") return LAST_STRICT;
  if (value === "stop-before-partial") return LAST_STOP;
  throw new TypeError("lastChunkHandling option must be \"loose\", \"strict\" or \"stop-before-partial\"");
}

// ---- encoding ------------------------------------------------------------------------------------------------------------

function encodeHex(state: TypedArrayState): string {
  const n = state.count;
  if (n === 0) return "";
  const src = state.token;
  const start = state.start;
  const out = bytes.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const b = bytes.loadU8(src, start + i);
    bytes.store8(out, i * 2, str.code(HEX, b >> 4));
    bytes.store8(out, i * 2 + 1, str.code(HEX, b & 15));
  }
  return str.fromAscii(out, 0, n * 2);
}

// ---- decoding (FromBase64 / FromHex) -------------------------------------------------------------------------------------

// The outcome of FromBase64 / FromHex: `count` bytes of `out`, `read` code units consumed, and the error (null: none).
class Decoded {
  constructor(readonly out: Bytes, readonly count: number, readonly read: number, readonly error: string | null) {}
}

const BAD_CHARACTER = "Found a character that cannot be part of a valid base64 string.";
const SINGLE_CHARACTER = "The base64 input terminates with a single character, excluding padding (=).";
const EXTRA_BITS = "The base64 input terminates with non-zero padding bits.";

function checkBase64(error: number): void {
  if (error !== 0) throw new SyntaxError(error === 1 ? BAD_CHARACTER : error === 2 ? SINGLE_CHARACTER : EXTRA_BITS);
}

const HEX_ERROR = "Input string must contain hex characters in even length";

function fromHex(s: string, maxLength: number): Decoded {
  const length = str.len(s);
  const half = length >> 1;
  const out = bytes.alloc(half < maxLength ? half : maxLength);
  if (length % 2 !== 0) return new Decoded(out, 0, 0, HEX_ERROR);
  let read = 0;
  let count = 0;
  while (read < length && count < maxLength) {
    const hi = hexValue(str.code(s, read));
    const lo = hexValue(str.code(s, read + 1));
    if (hi < 0 || lo < 0) return new Decoded(out, count, read, HEX_ERROR);
    read += 2;
    bytes.store8(out, count++, (hi << 4) | lo);
  }
  return new Decoded(out, count, read, null);
}

// ---- the methods ---------------------------------------------------------------------------------------------------------

export class __SetFromResult {
  constructor(readonly read: number, readonly written: number) {}
}

export function __uint8FromBase64(value: unknown, options: unknown): RtUint8Array {
  const s = requireString(value);
  const present = optionsOf(options);
  const url = alphabetOf(options, present);
  const lastChunk = lastChunkOf(options, present);
  const result = Encoding.decodeBase64(s, url, lastChunk, str.len(s));
  checkBase64(result.error);
  return new RtUint8Array(result.data);
}

export function __uint8FromHex(value: unknown): RtUint8Array {
  const result = fromHex(requireString(value), MAX_LENGTH);
  if (result.error !== null) throw new SyntaxError(result.error);
  return copyOfBytes(result.out, 0, result.count);
}

export function __uint8ToBase64(receiver: unknown, options: unknown): string {
  const state = requireUint8(receiver, "toBase64");
  const present = optionsOf(options);
  const url = alphabetOf(options, present);
  const omitPadding = present && __rt_truthy((options as { omitPadding?: unknown }).omitPadding);
  requireAttached(state, "toBase64");
  return Encoding.encodeBase64(receiver as Uint8Array, url, omitPadding);
}

export function __uint8ToHex(receiver: unknown): string {
  const state = requireUint8(receiver, "toHex");
  requireAttached(state, "toHex");
  return encodeHex(state);
}

export function __uint8SetFromBase64(receiver: unknown, value: unknown, options: unknown): __SetFromResult {
  const state = requireUint8(receiver, "setFromBase64");
  const s = requireString(value);
  const present = optionsOf(options);
  const url = alphabetOf(options, present);
  const lastChunk = lastChunkOf(options, present);
  requireAttached(state, "setFromBase64");
  const result = Encoding.decodeBase64(s, url, lastChunk, state.count);
  const count = result.data.byteLength;
  if (count > 0) bytes.copy(state.token, state.start, requireBuffer(result.data).token, 0, count);
  checkBase64(result.error);
  return new __SetFromResult(result.read, count);
}

export function __uint8SetFromHex(receiver: unknown, value: unknown): __SetFromResult {
  const state = requireUint8(receiver, "setFromHex");
  const s = requireString(value);
  requireAttached(state, "setFromHex");
  return written(state, fromHex(s, state.count));
}

// SetUint8ArrayBytes, then the error (the bytes decoded before it stay written).
function written(state: TypedArrayState, result: Decoded): __SetFromResult {
  if (result.count > 0) bytes.copy(state.token, state.start, result.out, 0, result.count);
  if (result.error !== null) throw new SyntaxError(result.error);
  return new __SetFromResult(result.read, result.count);
}

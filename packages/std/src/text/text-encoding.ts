import { Utf8Sequence, resetSequence, utf8Step, INVALID, PENDING, RECONSUME } from "./utf8-sequence.js";
import { __PlatformObject } from "../values/platform.js";
import { internal, bytes as storageBytes, is, str } from "lith:internal:core";
import { TypeError, RangeError } from "../values/errors.js";
import { Uint8Array, ViewState, __utf8Encode, __utf8Into, __utf8DefaultString, __validateDecodeSource, __decodeView, __byteAt, __decodeString, __decodeUnits } from "../binary/buffer.js";
import { StringCtor$fromCodePoint } from "./string.js";
import { __textEncoderString, __rt_truthy } from "../values/core.js";
import type { LegacyDecoder } from "lith:internal:system";
import { Encoding } from "lith:internal:system";
function requireEncoder(receiver: unknown): void {
  if (!(receiver instanceof TextEncoder)) throw new TypeError("Incompatible TextEncoder receiver");
}
export class TextEncoder extends __PlatformObject {
  get "@@toStringTag"(): string { return "TextEncoder"; }
  get encoding(): string { requireEncoder(this); return "utf-8"; }
  encode(input?: unknown): Uint8Array {
    requireEncoder(this);
    const source = is.undefined(input) ? "" : __textEncoderString(input, __utf8DefaultString);
    return __utf8Encode(source);
  }
  encodeInto(source: unknown, destination: unknown): { read: number; written: number } {
    requireEncoder(this);
    // Node26 baseline deliberately requires a primitive string, unlike WebIDL USVString.
    if (!is.string(source)) throw new TypeError("TextEncoder source must be a string");
    const result = __utf8Into(source as string, destination);
    return { read: result[0] as number, written: result[1] as number };
  }
}

class DecoderState extends Utf8Sequence {
  bomSeen = false;
  streaming = false;
  // A legacy (non-UTF-8) encoding: its WHATWG name and the native decoder (crates/lith-bytes-rt/src/encoding.rs, encoding_rs),
  // which keeps the pending sequence and the BOM state itself; null for UTF-8, which the code below decodes.
  constructor(readonly fatal: boolean, readonly ignoreBOM: boolean, readonly encoding: string, readonly native: LegacyDecoder | null) { super(); }
}
function requireDecoder(value: unknown): DecoderState {
  const state = TextDecoder.__stateOf(value);
  if (state === null) throw new TypeError("Incompatible TextDecoder receiver");
  return state;
}
function dictionary(value: unknown): boolean {
  if (is.null(value) || is.undefined(value)) return false;
  if (is.string(value) || is.number(value) || is.boolean(value) || is.bigint(value)) throw new TypeError("Decoder options must be an object");
  return true;
}
function asciiSpace(c: number): boolean { return c === 9 || c === 10 || c === 12 || c === 13 || c === 32; }
function utf8Label(label: string): boolean {
  let first = 0;
  let last = str.len(label);
  while (first < last && asciiSpace(str.code(label, first))) first++;
  while (last > first && asciiSpace(str.code(label, last - 1))) last--;
  const codes = storageBytes.alloc((last - first) * 2);
  for (let i = first; i < last; i++) {
    const c = str.code(label, i);
    storageBytes.store16(codes, (i - first) * 2, c >= 65 && c <= 90 ? c + 32 : c);
  }
  const normalized = str.fromCodeUnits(codes, 0, last - first);
  return normalized === "utf-8" || normalized === "utf8" || normalized === "unicode-1-1-utf-8" || normalized === "unicode11utf8" || normalized === "unicode20utf8" || normalized === "x-unicode20utf8";
}
export class TextDecoder extends __PlatformObject {
  get "@@toStringTag"(): string { return "TextDecoder"; }
  // hidden (#): the decoder's options and pending sequence; no own properties
  #state: DecoderState;
  @internal static __stateOf(value: unknown): DecoderState | null {
    return value instanceof TextDecoder ? value.#state : null;
  }
  constructor(label?: unknown, options?: unknown) {
    super();
    const name = is.undefined(label) ? "utf-8" : __textEncoderString(label, __utf8DefaultString);
    let fatal = false;
    let ignoreBOM = false;
    if (dictionary(options)) {
      const record = options as { fatal?: unknown; ignoreBOM?: unknown };
      fatal = __rt_truthy(record.fatal);
      ignoreBOM = __rt_truthy(record.ignoreBOM);
    }
    if (utf8Label(name)) { this.#state = new DecoderState(fatal, ignoreBOM, "utf-8", null); return; }
    const encoding = Encoding.nameForLabel(name);
    if (encoding === "" || encoding === "replacement") throw new RangeError("The \"" + (encoding === "" ? name : encoding) + "\" encoding is not supported");
    this.#state = new DecoderState(fatal, ignoreBOM, encoding, Encoding.decoder(encoding, fatal, ignoreBOM));
  }
  get encoding(): string { return requireDecoder(this).encoding; }
  get fatal(): boolean { return requireDecoder(this).fatal; }
  get ignoreBOM(): boolean { return requireDecoder(this).ignoreBOM; }
  decode(input?: unknown, options?: unknown): string {
    const state = requireDecoder(this);
    __validateDecodeSource(input);
    let stream = false;
    if (dictionary(options)) stream = __rt_truthy((options as { stream?: unknown }).stream);
    if (state.native === null) return decodeUtf8Input(state, input, stream);
    // The bytes are read in place: no user code runs while decoding.
    const view = __decodeView(input);
    const text = state.native.decode(view === null || view.size === 0 ? new Uint8Array(0) : new Uint8Array(view.buffer, view.start, view.size), stream);
    if (text === undefined) throw new TypeError("The encoded data was not valid for encoding " + state.encoding);
    return text;
  }
}
// std's own UTF-8 decodes (Response.text(), file reads): a fresh `new TextDecoder("utf-8", { ignoreBOM })` per call, which
// never reaches the legacy-encoding decoders, so a program that only reads text does not link them.
export function __utf8Decode(input: unknown, ignoreBOM: boolean): string {
  __validateDecodeSource(input);
  return decodeUtf8Input(new DecoderState(false, ignoreBOM, "utf-8", null), input, false);
}
// Event streams always use UTF-8. Keep BOM and partial-sequence state per connection
// without reaching label lookup or the legacy branch of TextDecoder.decode.
export class __Utf8StreamDecoder extends DecoderState {
  constructor() { super(false, false, "utf-8", null); }
  chunk(input: unknown, stream: boolean): string {
    __validateDecodeSource(input);
    return decodeUtf8Input(this, input, stream);
  }
}
function decodeUtf8Input(state: DecoderState, input: unknown, stream: boolean): string {
  const view = __decodeView(input);
  if (!state.streaming) { resetSequence(state); state.bomSeen = false; }
  state.streaming = stream;
  return decodeUtf8(state, view, view === null ? 0 : view.size, stream);
}
function malformed(state: DecoderState): never {
  // Node26 compatibility: discard this call's remainder/tail; commit no new BOM state.
  resetSequence(state);
  throw new TypeError("The encoded data was not valid for encoding utf-8");
}
// The WHATWG UTF-8 decoder over bytes [0, length) of a view. Whole sequences go through one runtime call
// (lithrt_string_decode_utf8, object/text_codec.rs) that copies ASCII and well-formed UTF-8 as they are (§4.2: UTF-8
// stays UTF-8) and otherwise substitutes U+FFFD per maximal subpart; fatal mode validates them first. Only what a chunk
// boundary cuts, and a beginning that may be a BOM, goes byte by byte. Every read goes through `view` (not a base address
// taken once): the view keeps the storage alive while strings are allocated (a raw address does not root it, C14).
function decodeUtf8(state: DecoderState, view: ViewState | null, length: number, stream: boolean): string {
  let text = "";
  let i = 0;
  // The stream has begun once a character, or its BOM, is complete: only then may the next chunk no longer start with one.
  let begun = state.bomSeen;
  let bomSeen = begun || state.ignoreBOM;
  if (!bomSeen && state.needed === 0 && length >= 3) {
    bomSeen = true;
    if (__byteAt(view!, 0) === 0xef && __byteAt(view!, 1) === 0xbb && __byteAt(view!, 2) === 0xbf) { i = 3; begun = true; }
  }
  for (;;) {
    if (bomSeen && state.needed === 0 && i < length) {
      const end = stream ? wholeSequences(view!, i, length) : length;
      if (end > i) {
        if (state.fatal && __decodeUnits(view!, i, end - i) < 0) malformed(state);
        text += __decodeString(view!, i, end - i);
        i = end;
      }
    }
    if (i === length && (stream || state.needed === 0)) break;
    let cp = INVALID;
    if (i === length) resetSequence(state);
    else {
      cp = utf8Step(state, __byteAt(view!, i));
      if (cp !== RECONSUME) i++;
    }
    if (cp === PENDING) continue;
    if (cp < 0) {
      if (state.fatal) malformed(state);
      cp = 65533;
    }
    if (!bomSeen) {
      bomSeen = true;
      begun = true;
      if (cp === 65279) continue;
    }
    text += StringCtor$fromCodePoint(cp);
  }
  state.bomSeen = begun || text !== "";
  return text;
}
// Where in [from, to) the last sequence starts if the end cuts it, else `to`. A lead byte always starts a sequence, so what
// is before it decodes the same alone, malformed or not.
function wholeSequences(view: ViewState, from: number, to: number): number {
  for (let at = to - 1; at >= from && at >= to - 3; at--) {
    const byte = __byteAt(view, at);
    if (byte < 0x80) break;
    if (byte >= 0xc0) return to - at < (byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2) ? at : to;
  }
  return to;
}

export {
  TextDecoder as __lib_TextDecoder,
  TextEncoder as __lib_TextEncoder,
};

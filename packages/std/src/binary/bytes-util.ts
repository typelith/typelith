import { __utf8Encode } from "./buffer.js";
// The bytes of a `string | Uint8Array` argument of the lith:* platform modules: a string is its UTF-8 (lone surrogates as
// U+FFFD, as TextEncoder), a Uint8Array is used as it is.
export function __bytesOf(data: string | Uint8Array): Uint8Array {
  if (typeof data === "string") return __utf8Encode(data);
  return data;
}

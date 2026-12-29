// Public declarations are inlined by gen-dts from the same implementation.
export { FieldTable, SerdeError, TAG_ARRAY, TAG_BOOL, TAG_BYTES, TAG_INT, TAG_MAP, TAG_NULL, TAG_NUMBER, TAG_STRING } from "./serde-cursor.js";
export type { SerdeReader, SerdeWriter } from "./serde-cursor.js";
export { json, json5, cbor, toml, yaml, dotenv, decode, safeDecode, encode, codec } from "./serde-api.js";
export type { DecodeFormat, Format, TextInput, FieldCodec, NamingCase, CodecOptions, SafeResult, Decoder, Codec } from "./serde-api.js";

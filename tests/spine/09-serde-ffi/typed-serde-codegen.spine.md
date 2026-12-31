# Serde Codegen: Typed JSON/CBOR Reader & Writer Synthesis (packages/std/macros/serde)

Within a module, `lith:serde` shares readers and writers for the same type, format and options.
Direct calls on a fresh `codec<T>()` or a private `const` need only the methods they call.
Exporting the codec, passing it to another function or inspecting its keys keeps the full interface.

Object readers dispatch by field id. A single catch uses the saved id to recover the wire name
even if a nested read has advanced the cursor. Each group of 30 fields has one required-mask
check. Only a failed check looks up the first missing field and its expected kind. The std
helpers that construct and throw `SerdeError` return `never` and stay out of line.

```ts
// @proves: the macros of lith:serde synthesize specialized static encoder/decoder routines for structs, discriminated unions, renameAll, and custom with-converters without runtime reflection.
// @lib: lith
// @hir-require: __writeSerde$
// @hir-require: __readJson$
// @ll-forbid: lithrt_json_parse

import { json, cbor, encode, decode, safeDecode, codec } from "lith:serde";

type Event =
  | { kind: "click"; xPos: number }
  | { kind: "key"; keyName: string };

interface Envelope {
  id: number;
  event: Event;
}

const toInt = (s: string): number => Number(s);
const eventCodec = codec<Envelope>(json);

export function roundTripSerde(raw: string): Uint8Array {
  const env = decode<Envelope>(json, raw, { renameAll: "snake_case" });
  const custom = decode<{ count: number }>(json, '{"count":"7"}', { with: { count: { fromWire: toInt } } });
  const check = safeDecode<Event>(json, '{"kind":"click","xPos":1}');
  const quick = JSON.parse<Event>('{"kind":"key","keyName":"Enter"}');
  if (check.ok && quick.kind === "key" && custom.count > 0) {
    eventCodec.encode(env);
  }
  return encode<Envelope>(cbor, env);
}
```

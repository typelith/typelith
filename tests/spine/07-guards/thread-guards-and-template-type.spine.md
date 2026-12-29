# Type Guards & Soundness: typeof, instanceof & Discriminated-Union Casts

```ts
// @proves: typeof and instanceof guards on an unknown value select the branch in MIR, the cast to a discriminated union stays a runtime check, and its members are read through property tables.
// @verify-full: true
// @fn: classifyPacket
// @mir-require: typeof v0
// @mir-require: instanceof v0, @"demo:main.ts#RawBox"
// @mir-require: convert.check v0
// @mir-require: get.table
// @ll-require: lith_cg_typeof
// @ll-require: lith_cg_instanceof

type Packet =
  | { kind: "num"; value: number }
  | { kind: "txt"; label: string };

class RawBox {
  constructor(public code: number) {}
}

export function classifyPacket(input: unknown): number {
  if (typeof input === "number") return input | 0;
  if (input instanceof RawBox) return input.code | 0;
  const pkt = input as Packet;
  return pkt.kind === "num" ? (pkt.value | 0) : pkt.label.length;
}
```

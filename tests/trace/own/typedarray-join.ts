const unsigned = new Uint8Array(new ArrayBuffer(9), 2, 5);
const signed = new Int8Array(unsigned.buffer, 2, 5);
unsigned.set([0, 127, 128, 255, 1]);
for (const separator of [undefined, null, true, false, 7, "", ":", "😀"]) {
  console.log(unsigned.join(separator), signed.join(separator));
}
console.log(signed.join("|"), unsigned.join("|"));
let seen = "";
class Separator {
  toString(): object { seen += "toString,"; return {}; }
  valueOf(): string { seen += "valueOf,"; unsigned[0] = 255; return "~"; }
}
console.log(unsigned.join(new Separator()), seen);
seen = "";
console.log(new Int8Array(0).join(new Separator()), seen);
const encoder = new TextEncoder();
function encoded(value: unknown): void {
  try {
    const output = encoder.encode(value);
    let dump = "";
    for (let i = 0; i < output.length; i++) dump += "," + output[i];
    console.log(dump);
  } catch (error) { console.log("encode error"); }
}
class CustomJoin extends Uint8Array {
  override join(...args: unknown[]): string { console.log("custom join", this[0], args.length); return "custom"; }
}
const custom = new CustomJoin([7]);
encoded(custom);
class RawJoin extends Int8Array {
  constructor(readonly result: unknown) { super(0); }
  // @ts-ignore Intentional incompatible override: exercise raw JS method results.
  override join(): unknown { console.log("raw join"); return this.result; }
}
for (const value of [undefined, null, false, true, 0, 7, NaN, ""]) encoded(new RawJoin(value));
class ObjectJoin extends Uint8Array {
  // @ts-ignore Intentional incompatible override: OrdinaryToPrimitive must try valueOf.
  override join(): object { console.log("object join"); return {}; }
  valueOf(): string { console.log("fallback valueOf"); return "utf8"; }
}
encoded(new ObjectJoin(0));
console.log(new TextDecoder(new ObjectJoin(0)).encoding);
class UndefinedJoin extends Int8Array {
  // @ts-ignore Getter intentionally shadows a native method with undefined.
  override get join(): undefined { console.log("get undefined join"); return undefined; }
}
encoded(new UndefinedJoin(0));
class SetterJoin extends Uint8Array {
  // @ts-ignore Setter-only member intentionally shadows the inherited join method.
  override set join(value: unknown) { console.log("unexpected setter"); }
}
encoded(new SetterJoin(0));
class FieldJoin extends Int8Array {
  // @ts-ignore Explicit own undefined is not the inherited default join.
  override join: undefined = undefined;
}
encoded(new FieldJoin(0));
class OwnString extends Uint8Array {
  // @ts-ignore The explicit toString must avoid this poisoned join getter.
  override get join(): undefined { throw new Error("join getter"); }
  override toString(): string { return "own"; }
}
encoded(new OwnString(0));
class ObjectJoinFailure extends Uint8Array {
  // @ts-ignore Neither method supplies a primitive.
  override join(): object { return {}; }
  valueOf(): object { return {}; }
}
encoded(new ObjectJoinFailure(0));

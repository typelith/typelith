// The dynamic-`this` probes split out of typedarray-join.ts (methods taken as values and called with foreign or non-typed-array receivers);
const unsigned = new Uint8Array(new ArrayBuffer(9), 2, 5);
const signed = new Int8Array(unsigned.buffer, 2, 5);
unsigned.set([0, 127, 128, 255, 1]);
const unsignedJoin = unsigned.join as unknown as (this: unknown, separator?: unknown) => string;
const signedJoin = signed.join as unknown as (this: unknown, separator?: unknown) => string;
console.log(unsignedJoin.call(signed, "|"), signedJoin.call(unsigned, "|"));
let seen = "";
class Separator {
  toString(): object { seen += "toString,"; return {}; }
  valueOf(): string { seen += "valueOf,"; unsigned[0] = 255; return "~"; }
}
class PoisonJoin extends Int8Array {
  override get length(): number { throw new Error("length"); }
  override get buffer(): ArrayBuffer { throw new Error("buffer"); }
  override join(): string { throw new Error("join"); }
}
const poison = new PoisonJoin(3);
poison[0] = -1;
console.log(unsignedJoin.call(poison, ":"));
function separatorExpression(): Separator { console.log("argument expression"); return new Separator(); }
seen = "";
try { unsignedJoin.call({}, separatorExpression()); } catch (error) { console.log("brand", seen); }
export {};

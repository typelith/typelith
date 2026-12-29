const buffer = new ArrayBuffer(8);
const u = new Uint8Array(buffer, 1, 4);
const signed = new Int8Array(buffer, 1, 4);
class Sub extends Uint8Array {}
const sub = new Sub(buffer, 1, 4);
function unionRead(view: Uint8Array | Int8Array): void { console.log(view[0], view[99]); }
function genericRead<T extends Uint8Array>(view: T): void { console.log(view[0], view[99]); }
function checkStores(u: Uint8Array, signed: Int8Array): void {
  // Byte stores must retain modular ToInt32 for all numbers, including values
  // outside the machine integer range; the assignment result stays the RHS.
  const values = [NaN, Infinity, -Infinity, -0, -1.9, 1.9, 255.9, 256.9,
    -2147483649, 2147483648, 4294967297, -4294967297, 2 ** 53, 1e100];
  for (const value of values) {
    const unsignedResult = (u[0] = value);
    const signedResult = (signed[1] = value);
    console.log(u[0], signed[1], Object.is(unsignedResult, value), Object.is(signedResult, value));
  }
}
function work(): void {
  unionRead(signed); genericRead(sub);
  checkStores(u, signed);
  const missing = u[99];
  console.log(missing, typeof missing, missing === undefined);
  let converted = 0;
  const raw = { valueOf(): number { converted++; return 255; } };
  const assigned: unknown = (u[0] = Number(raw));
  console.log(assigned === raw, converted, u[0], signed[0], sub[0]);
  const outAssigned: unknown = (u[99] = Number(raw));
  console.log(outAssigned === raw, converted, u[99]);
  const piece = u.subarray(1,3); piece[0] = 129;
  console.log(piece.buffer === buffer, piece.byteOffset, piece.length, u[1], signed[1]);
  let log = "";
  function receiver(): Uint8Array { log += "b"; return u; }
  function key(): number { log += "k"; return 0; }
  function rhs(): unknown { log += "r"; return { valueOf(): number { log += "v"; return 258; } }; }
  receiver()[key()] = Number(rhs()); console.log(log, u[0]);
  log = "";
  function badKey(): number { log += "k"; throw new Error("key before RHS"); }
  try { receiver()[badKey()] = Number(rhs()); } catch(e) { console.log((e as Error).message, log); }
  let index = 0; let target = u;
  const other = new Uint8Array(4);
  target[index] = (target = other, index = 1, 11);
  console.log(u[0], other[0], other[1]);
  u[-0] = 22; console.log(u[0], u[-0], u["0"]);
  u["NaN"] = Number(raw); u["Infinity"] = Number(raw); u[-1] = Number(raw); u[1.5] = Number(raw); u[2 ** 53] = Number(raw);
  try { u[999] = Number({ valueOf(): number { throw new Error("converted OOB"); } }); } catch(e) { console.log((e as Error).message); }
  // (the @ts-ignore'd OOB increment "u[999]++" reads undefined as a number: a type lie, now a TypeError)
}
work();

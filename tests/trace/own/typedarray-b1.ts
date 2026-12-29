const buffer = new ArrayBuffer(9);
const u = new Uint8Array(buffer, 1, 7);
const s = new Int8Array(buffer, 1, 7);
console.log(u.length, u.byteLength, u.byteOffset, u.buffer === buffer);
for (const value of [-257, -129, -128, -1, 0, 127, 128, 255, 256, 257, NaN, Infinity]) {
  u[1] = value;
  console.log(u[1], s[1], new DataView(buffer).getUint8(2));
}
u[-0] = 33;
console.log(u[0]);
const oob = u[99];
console.log(oob === undefined, typeof oob, Number.isNaN(oob));
console.log(u[-1], u[0.5], u[NaN], u[Infinity], u['-1'], u['1.5'], u['NaN'], u['Infinity']);
u['0'] = 44;
console.log(u[0]);
const sub = s.subarray(1, -1);
console.log(sub.length, sub.byteOffset, sub.buffer === buffer);
sub[0] = -2;
console.log(s[1], u[1]);
let seen = '';
// writing an object with valueOf through `as unknown as number`: TypeError at the `as`, see typedarray-valueof-lie.ts
class Offset { valueOf(): number { seen += 'offset '; return 10; } }
class Length { valueOf(): number { seen += 'length '; return 1; } }
try { new Uint8Array(buffer, new Offset(), new Length()); } catch(e) { console.log((e as Error).name, seen); }
console.log(ArrayBuffer.isView(u), ArrayBuffer.isView(s), ArrayBuffer.isView(sub), ArrayBuffer.isView(new DataView(buffer)), ArrayBuffer.isView(buffer), ArrayBuffer.isView({}));
class Poison extends Uint8Array {
  __length: number = 0;
  __start: number = 99;
  __bytes: number[] = [];
  override get length(): number { throw new Error('poison'); }
  override get buffer(): ArrayBuffer { throw new Error('poison'); }
}
const poison = new Poison(buffer, 1, 7);
poison[0] = 255;
const poisonSub = poison.subarray(0, 2);
console.log(poison[0], poisonSub[0]);
poisonSub[0] = 7;
console.log(poison[0], poisonSub[0]);
let current = u;
let key = 1;
const other = new Uint8Array(3);
function rebindRhs(): number { current = other; key = 2; return 9; }
current[key] = rebindRhs();
console.log(u[1], other[2], key, current === other);
// (the two writes through `value as unknown as number` are likewise covered by typedarray-valueof-lie.ts)

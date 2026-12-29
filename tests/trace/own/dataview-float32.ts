const buffer = new ArrayBuffer(13);
const view = new DataView(buffer, 1, 11);
for (const value of [0, -0, 5e-324, -5e-324, 2 ** -150, -(2 ** -150), 2 ** -149, -(2 ** -149), 3 * 2 ** -150, 5 * 2 ** -150, 2 ** -126 - 2 ** -150, 2 ** -126, 1 + 2 ** -24, 1 + 3 * 2 ** -24, 16777217, 16777219, 3.4028234663852886e38, 3.4028235677973366e38, Infinity, -Infinity]) {
  view.setFloat32(1, value);
  console.log(view.getUint32(1), Object.is(view.getFloat32(1), Math.fround(value)));
  view.setFloat32(3, value, true);
  console.log(view.getUint32(3, true), Object.is(view.getFloat32(3, true), Math.fround(value)));
}
for (const bits of [0, 2147483648, 1, 8388607, 8388608, 1065353216, 2139095039, 2139095040, 4286578688, 2139095041, 4290772993]) {
  view.setUint32(1, bits);
  const n = view.getFloat32(1);
  console.log(Number.isNaN(n), n === 0 ? 1 / n : Number.isFinite(n));
}
view.setFloat32(0, NaN);
console.log(Number.isNaN(view.getFloat32(0)));
let seen = '';
class Offset { valueOf(): number { seen += 'offset '; return 9; } }
class Value { valueOf(): number { seen += 'value '; return 1.5; } }
try { view.setFloat32(new Offset(), new Value()); } catch(e) { console.log((e as Error).name, seen); }
class Poison extends DataView {
  __size: number = 0;
  __start: number = 99;
  __buffer: null = null;
  override getUint32(): number { throw new Error('poison'); }
  override setUint32(): void { throw new Error('poison'); }
  override getFloat64(): number { throw new Error('poison'); }
  override setFloat64(): void { throw new Error('poison'); }
  __offset(): number { throw new Error('poison'); }
  __absolute(): number { throw new Error('poison'); }
}
const poison = new Poison(buffer, 1, 8);
poison.setFloat32(1, -0, true);
console.log(Object.is(poison.getFloat32(1, true), -0));

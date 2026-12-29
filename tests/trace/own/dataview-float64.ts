const buffer = new ArrayBuffer(19);
const view = new DataView(buffer, 1, 17);
for (const value of [0, -0, 5e-324, -5e-324, 2.225073858507201e-308, 2.2250738585072014e-308, 1.7976931348623157e308, -1.7976931348623157e308, 1.5, Infinity, -Infinity]) {
  view.setFloat64(1, value);
  console.log(view.getUint32(1), view.getUint32(5), Object.is(view.getFloat64(1), value));
  view.setFloat64(3, value, true);
  console.log(view.getUint32(3, true), view.getUint32(7, true), Object.is(view.getFloat64(3, true), value));
}
view.setFloat64(0, NaN);
console.log(Number.isNaN(view.getFloat64(0)));
let seen = '';
class Offset { valueOf(): number { seen += 'offset '; return 12; } }
class Value { valueOf(): number { seen += 'value '; return 1.5; } }
try { view.setFloat64(new Offset(), new Value()); } catch(e) { console.log((e as Error).name, seen); }
class Poison extends DataView {
  __size: number = 0;
  __start: number = 99;
  __buffer: null = null;
  override getUint32(): number { throw new Error('poison'); }
  override setUint32(): void { throw new Error('poison'); }
  __offset(): number { throw new Error('poison'); }
  __absolute(): number { throw new Error('poison'); }
}
const poison = new Poison(buffer, 1, 16);
poison.setFloat64(1, -0, true);
console.log(Object.is(poison.getFloat64(1, true), -0));

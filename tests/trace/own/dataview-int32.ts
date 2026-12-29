const buffer = new ArrayBuffer(13);
const view = new DataView(buffer, 1, 11);
for (const value of [-4294967297, -2147483649, -2147483648, -1, -0, 0, 2147483647, 2147483648, 4294967295, 4294967296, 9007199254740991, NaN, Infinity, 1e100]) {
  view.setUint32(1, value);
  console.log(view.getUint32(1), view.getInt32(1), view.getUint32(1, true));
  view.setInt32(3, value, true);
  console.log(view.getUint32(3, true), view.getInt32(3, true), view.getUint32(3));
}
let seen = '';
class Offset { valueOf(): number { seen += 'offset '; return 9; } }
class Value { valueOf(): number { seen += 'value '; return 1; } }
try { view.setInt32(new Offset(), new Value()); } catch(e) { console.log((e as Error).name, seen); }
class PoisonView extends DataView {
  __size: number = 0;
  __start: number = 99;
  __buffer: null = null;
  override getUint32(): number { throw new Error('get override'); }
  override setUint32(): void { throw new Error('set override'); }
  __offset(): number { throw new Error('offset override'); }
  __absolute(): number { throw new Error('absolute override'); }
}
const poison = new PoisonView(buffer, 1, 8);
poison.setInt32(1, -2147483648, true);
console.log(poison.getInt32(1, true));

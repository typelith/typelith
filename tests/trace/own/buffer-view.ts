console.log(ArrayBuffer.isView({}), ArrayBuffer.isView(undefined));
let coldSeen = '';
class ColdOffset { valueOf(): number { coldSeen += 'unexpected'; return 0; } }
try { new DataView({}, new ColdOffset()); } catch(e) { console.log((e as Error).name, coldSeen); }
const buffer = new ArrayBuffer(12);
const view = new DataView(buffer, 1, 9);
const other = new DataView(buffer, 2, 7);
console.log(buffer.byteLength, view.byteOffset, view.byteLength, view.buffer === buffer, other.buffer === buffer);
view.setUint16(1, 0x1234);
console.log(view.getUint8(1), view.getUint8(2), other.getUint16(0), view.getUint16(1, true));
other.setInt16(1, -129, true);
console.log(view.getInt16(2, true), view.getUint16(2, true));
view.setInt8(0, -1);
console.log(view.getInt8(0), view.getUint8(0));
const copy = buffer.slice(2, 6);
const copied = new DataView(copy);
console.log(copy === buffer, copy.byteLength, copied.getUint8(0), copied.getUint8(1));
copied.setUint8(0, 99);
console.log(copied.getUint8(0), view.getUint8(1));
for (const n of [-1, Infinity, 9007199254740992]) {
  try { console.log(new ArrayBuffer(n).byteLength); } catch(e) { console.log((e as Error).name); }
}
for (const i of [-1, 9, 4294967296]) {
  try { console.log(view.getUint8(i)); } catch(e) { console.log((e as Error).name); }
}
console.log(new ArrayBuffer(-0.9).byteLength, new DataView(buffer, 12).byteLength);

console.log(Object.keys(buffer).length, Object.values(buffer).length, Object.entries(buffer).length);
console.log(Object.keys(view).length, Object.values(view).length, Object.entries(view).length);

class BufferChild extends ArrayBuffer { marker: number = 7; }
class ViewChild extends DataView { marker: number = 9; }
const childBuffer = new BufferChild(4);
const childView = new ViewChild(childBuffer);
console.log(Object.keys(childBuffer), Object.values(childBuffer));
console.log(Object.keys(childView), Object.values(childView));
class BufferPoison extends ArrayBuffer {
  __size: number = 99;
  __bytes: number[] = [99];
  override get byteLength(): number { throw new Error('public length override'); }
  __readByte(): number { throw new Error('read override'); }
  __writeByte(): void { throw new Error('write override'); }
}
class ViewPoison extends DataView {
  __size: number = 99;
  __start: number = 99;
  __buffer: null = null;
  __offset(): number { throw new Error('offset override'); }
  __absolute(): number { throw new Error('absolute override'); }
  override getUint8(): number { throw new Error('get override'); }
  override getUint16(): number { throw new Error('get override'); }
  override setUint8(): void { throw new Error('set override'); }
  override setUint16(): void { throw new Error('set override'); }
}
const poisonBuffer = new BufferPoison(4);
const poisonView = new ViewPoison(poisonBuffer);
poisonView.setInt8(0,-1);
poisonView.setInt16(1,-129,true);
console.log(poisonView.byteLength, poisonView.getInt8(0), poisonView.getInt16(1,true));
const poisonCopy = poisonBuffer.slice(0,4);
console.log(new DataView(poisonCopy).byteLength, new DataView(poisonCopy).getInt8(0));

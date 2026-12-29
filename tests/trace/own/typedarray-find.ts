const u = new Uint8Array([0, 128, 255, 3]);
const s = new Int8Array(u.buffer);
console.log(s.find(v => v < 0), s.findIndex(v => v < 0), s.findLast(v => v < 0), s.findLastIndex(v => v < 0));
console.log(u.find(v => v === 0), u.findIndex(v => v === 0), u.findLast(v => v === 0), u.findLastIndex(v => v === 0));
console.log(u.find(() => false), u.findIndex(() => false), u.findLast(() => false), u.findLastIndex(() => false));
console.log(s.findLast((value, index, array) => {
 console.log('visit', value, index, array === s, array[index]);
 if(index === 3) u[0] = 255;
 return index === 0;
}));
console.log(s.findIndex((...args: [number, number, Uint8Array | Int8Array]) => { console.log('args', args.length, args[1], args[2] === s); return true; }));
const sentinel = {};
try { s.findLastIndex(() => { throw sentinel; }); } catch(e) { console.log('throw', e === sentinel); }
const empty = new Uint8Array(0);
console.log(empty.find(() => { throw sentinel; }), empty.findIndex(() => { throw sentinel; }), empty.findLast(() => { throw sentinel; }), empty.findLastIndex(() => { throw sentinel; }));
type Raw = { find(callback: unknown): unknown; findIndex(callback: unknown): unknown; findLast(callback: unknown): unknown; findLastIndex(callback: unknown): unknown };
const raw = empty as unknown as Raw;
try { raw.find(null); } catch(e) { console.log('empty callback', e instanceof TypeError); }
try { raw.findIndex(0); } catch(e) { console.log('empty callback', e instanceof TypeError); }
try { raw.findLast(undefined); } catch(e) { console.log('empty callback', e instanceof TypeError); }
try { raw.findLastIndex({}); } catch(e) { console.log('empty callback', e instanceof TypeError); }
class Poison extends Int8Array { override get length(): number { throw sentinel; } override get buffer(): ArrayBuffer { throw sentinel; } }
const poison = new Poison([1, 255, 3]);
console.log(poison.find((value,index,array) => { console.log('poison',value,index,array === poison); return value < 0; }));
const backing = new ArrayBuffer(7), offset = new Int8Array(backing,2,3), alias = new DataView(backing);
alias.setUint8(2,1); alias.setUint8(3,2); alias.setUint8(4,3);
console.log(offset.findLast((value,index) => { console.log('offset',value,index); if(index === 2)alias.setUint8(3,255); return value < 0; }));
console.log(s.find((value:number,index:number,array:Uint8Array|Int8Array) => array === s && index === 0));
console.log(u.find((value:number,index:number,array:Uint8Array) => array === u && index === 0));
console.log(s.findLast((value:number,index:number,array:Int8Array) => array === s && index === 0));
const capture = new Uint8Array([7,8]);
console.log(capture.find((value,index) => { capture[index] = 99; return true; }), capture[0]);
console.log(capture.findLast((value,index) => { capture[index] = 100; return true; }), capture[1]);
console.log(s.find((value,index,array) => { console.log('null',array === s,index);return true; }));

const u = new Uint8Array([1,128,255,4]), s = new Int8Array(u.buffer);
console.log(u.reduce((acc,value) => acc + value), s.reduceRight((acc,value) => acc + value));
console.log(s.reduce((acc:number,value:number,index:number,array:Uint8Array|Int8Array) => { console.log('forward',value,index,array === s);return acc + value; },0));
console.log(s.reduceRight((acc:number,value:number,index:number,array:Uint8Array|Int8Array) => { console.log('backward',value,index,array === s);return acc + value; },0));
console.log(u.reduce((acc:string,value) => acc + ':' + value,'start'));
const initial = { count: 0 };
console.log(s.reduce((acc,value,index,array) => { acc.count += value;console.log('object',acc === initial,index,array === s);return acc; },initial) === initial, initial.count);
const empty = new Uint8Array(0), one = new Int8Array([255]);
console.log(one.reduce(() => { throw 1; }), one.reduceRight(() => { throw 1; }));
console.log(empty.reduce((acc:undefined) => acc,undefined),empty.reduceRight((acc:null) => acc,null));
try { empty.reduce(() => 0); } catch(e) { console.log('empty',e instanceof TypeError); }
try { empty.reduceRight(() => 0); } catch(e) { console.log('empty',e instanceof TypeError); }
type Raw = { reduce(callback:unknown,...initial:unknown[]):unknown;reduceRight(callback:unknown,...initial:unknown[]):unknown };
const raw = empty as unknown as Raw;
try { raw.reduce(null,1); } catch(e) { console.log('callback',e instanceof TypeError); }
try { raw.reduceRight({},1); } catch(e) { console.log('callback',e instanceof TypeError); }
console.log(raw.reduce(() => { throw 1; },undefined,99));
const buffer = new ArrayBuffer(7), view = new Int8Array(buffer,2,3), alias = new DataView(buffer);
alias.setUint8(2,1);alias.setUint8(3,2);alias.setUint8(4,3);
console.log(view.reduceRight((acc:number,value:number,index:number) => { console.log('shared',value,index);if(index === 2)alias.setUint8(3,255);return acc + value; },0));
const sentinel = {};
try { s.reduce(() => { throw sentinel; },0); } catch(e) { console.log('throw',e === sentinel); }
class Poison extends Int8Array { override get length():number { throw sentinel; } override get buffer():ArrayBuffer { throw sentinel; } }
const poison = new Poison([255,2]);
console.log(poison.reduce((acc:number,value:number,index:number,array:Uint8Array|Int8Array) => { console.log('poison',index,array === poison);return acc + value; },0));
console.log(u.reduce((acc:number,value:number,index:number,array:Uint8Array) => array === u ? acc + value : 0,0));
console.log(s.reduceRight((acc:number,value:number,index:number,array:Int8Array) => array === s ? acc + value : 0,0));

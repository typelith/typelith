// The dynamic-`this` probes split out of typedarray-reduce.ts (methods taken as values and called with foreign receivers, a this-typed callback);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u = new Uint8Array([1,128,255,4]), s = new Int8Array(u.buffer);
type NumericReduce = (this: Uint8Array | Int8Array, callback: (acc: number, value: number, index: number, array: Uint8Array | Int8Array) => number, initial: number) => number;
// Select the numeric overload before Function.call; a generic method value's .call
// otherwise instantiates its accumulator parameter as unknown in TypeScript.
const reduce: NumericReduce = u.reduce, right: NumericReduce = u.reduceRight;
console.log(reduce.call(s,(acc:number,value:number,index:number,array:Uint8Array|Int8Array) => { console.log('forward',value,index,array === s);return acc + value; },0));
console.log(right.call(s,(acc:number,value:number,index:number,array:Uint8Array|Int8Array) => { console.log('backward',value,index,array === s);return acc + value; },0));
console.log(reduce.call(s,function(this:undefined,...args:[number,number,number,Uint8Array|Int8Array]) { console.log('args',this === undefined,args.length,args[2],args[3] === s);return args[0] + args[1]; },0));
const buffer = new ArrayBuffer(7), view = new Int8Array(buffer,2,3), alias = new DataView(buffer);
alias.setUint8(2,1);alias.setUint8(3,2);alias.setUint8(4,3);
console.log(right.call(view,(acc:number,value:number,index:number) => { console.log('shared',value,index);if(index === 2)alias.setUint8(3,255);return acc + value; },0));
const sentinel = {};
try { reduce.call(s,() => { throw sentinel; },0); } catch(e) { console.log('throw',e === sentinel); }
class Poison extends Int8Array { override get length():number { throw sentinel; } override get buffer():ArrayBuffer { throw sentinel; } }
const poison = new Poison([255,2]);
console.log(reduce.call(poison,(acc:number,value:number,index:number,array:Uint8Array|Int8Array) => { console.log('poison',index,array === poison);return acc + value; },0));
const context = { marker: 42 };
function bound(this:typeof context,prefix:string,acc:number,value:number,index:number,array:Uint8Array|Int8Array):number { console.log('bound',this === context,prefix,index,array === s);return acc + value; }
console.log(right.call(s,bound.bind(context,'prefix'),0));

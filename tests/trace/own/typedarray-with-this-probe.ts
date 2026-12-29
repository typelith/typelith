// The dynamic-`this` probes split out of typedarray-with.ts (methods taken as values and called with foreign or overriding receivers);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u = new Uint8Array([1,128,255]), s = new Int8Array(u.buffer);
const method = u.with;
const unsigned = s.with.call(u,-1,256), signed = method.call(s,0,255);
console.log(unsigned instanceof Uint8Array, signed instanceof Int8Array, unsigned.join(), signed.join());
const sentinel={};
class Poison extends Int8Array {
 override get length():number{throw sentinel;}
 override get buffer():ArrayBuffer{throw sentinel;}
 override slice():Uint8Array|Int8Array{throw sentinel;}
 override with(index:unknown,value:unknown):Uint8Array|Int8Array{throw sentinel;}
}
const backing=new ArrayBuffer(7),poison=new Poison(backing,2,3),alias=new DataView(backing);
alias.setUint8(2,255);alias.setUint8(3,128);alias.setUint8(4,3);
const out=method.call(poison,-1,{valueOf():number{alias.setUint8(3,127);return 256;}});
console.log('poison',out instanceof Int8Array,out instanceof Poison,out.join(),out.byteOffset,out.length);
alias.setUint8(2,42);out[1]=9;
console.log('independent',out.join(),alias.getInt8(2),alias.getInt8(3));

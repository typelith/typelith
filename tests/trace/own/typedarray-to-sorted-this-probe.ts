// The dynamic-`this` probes split out of typedarray-to-sorted.ts (a method taken as a value and called with a foreign or overriding receiver, a this-typed comparator);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u=new Uint8Array([255,2,128,10,0]),s=new Int8Array([255,2,128,10,0]);
const method=u.toSorted,us=u.toSorted(),ss=method.call(s);
console.log(us instanceof Uint8Array,ss instanceof Int8Array,us.join(),ss.join(),u.join(),s.join());
const x=new Int8Array([3,1,2]);let first=true;
const sentinel={};
type Raw={toSorted(compare?:unknown):Uint8Array|Int8Array};
const raw=x as unknown as Raw;let gets=0,calls=0,protocol=true;
class Result{get valueOf():()=>number{gets++;return()=>{calls++;x[2]=100;return NaN;};}}
const result=raw.toSorted(function(this:undefined,...args:[number,number]):unknown{protocol=protocol&&this===undefined&&args.length===2;return new Result();});
console.log('convert',gets===calls,gets>0,protocol,result.join(),x.join());
class Poison extends Int8Array{override get length():number{throw sentinel;}override get buffer():ArrayBuffer{throw sentinel;}override toSorted():Uint8Array|Int8Array{throw sentinel;}override sort():Uint8Array|Int8Array{throw sentinel;}}
const p=new Poison([2,255,128]);const base=method.call(p);console.log('poison',base instanceof Int8Array,base instanceof Poison,base.join(),p[0],p[1],p[2]);

// The dynamic-`this` probes split out of typedarray-sort.ts (a method taken as a value and called with a foreign or overriding receiver, a this-typed comparator);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u=new Uint8Array([255,2,128,10,0]),s=new Int8Array([255,2,128,10,0]);
const sort=u.sort;
console.log(sort.call(s,(a,b)=>b-a)===s,s.join());
const x=new Int8Array([3,1,2]);let first=true;
x.sort((a,b)=>{if(first){first=false;x[0]=99;x.sort((c,d)=>d-c);}return a-b;});console.log('reenter',x.join());
const sentinel={};
type Raw={sort(compare?:unknown):unknown};
const raw=x as unknown as Raw;
let gets=0,calls=0,protocol=true;
class Result { get valueOf():()=>number { gets++;return()=>{calls++;x[2]=100;return NaN;}; } }
raw.sort(function(this:undefined,...args:[number,number]):unknown{protocol=protocol&&this===undefined&&args.length===2;return new Result();});
class Poison extends Int8Array{override get length():number{throw sentinel;}override get buffer():ArrayBuffer{throw sentinel;}override sort():Uint8Array|Int8Array{throw sentinel;}}
const p=new Poison([2,255,128]);console.log('poison',sort.call(p)===p,p[0],p[1],p[2]);

// The dynamic-`this` probes split out of typedarray-filter.ts (methods taken as values and called with foreign or overriding receivers, a this-typed predicate with a thisArg);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u=new Uint8Array([0,127,128,255]),s=new Int8Array(u.buffer),method=u.filter,join=u.join;
const unsigned=u.filter(v=>v>127),signed=method.call(s,v=>v<0);
const buffer=new ArrayBuffer(7),v=new Int8Array(buffer,2,3),alias=new DataView(buffer);
alias.setUint8(2,1);alias.setUint8(3,2);alias.setUint8(4,3);
const context={marker:42};
const out=method.call(v,function(this:typeof context,...args:[number,number,Uint8Array|Int8Array]):unknown{console.log('predicate',args[0],args[1],args[2]===v,this===context,args.length);alias.setUint8(2+args[1],42);if(args[1]<2)alias.setUint8(3+args[1],255);return true;},context);
const sentinel={};let calls=0;
class Poison extends Int8Array{override get length():number{throw sentinel;}override get buffer():ArrayBuffer{throw sentinel;}override filter():Uint8Array|Int8Array{throw sentinel;}}
const p=new Poison([255,128,1]);let nested=false;
const selected=method.call(p,(value,index,array)=>{console.log('poison',index,array===p);if(!nested){nested=true;console.log('nested',method.call(p,()=>false)[0]);}return value<0;});
console.log('selected',join.call(selected),selected[0],selected[1]);

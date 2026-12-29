// The dynamic-`this` probes split out of typedarray-map.ts (methods taken as values and called with foreign or overriding receivers, a this-typed callback with a thisArg);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const u=new Uint8Array([0,127,128,255]),s=new Int8Array(u.buffer);
const method=u.map,join=u.join;
const unsigned=u.map(value=>value+130),signed=method.call(s,value=>value+130);
const backing=new ArrayBuffer(7),v=new Int8Array(backing,2,3),alias=new DataView(backing);
alias.setUint8(2,1);alias.setUint8(3,2);alias.setUint8(4,3);
type Raw={map(callback:unknown,thisArg?:unknown):Uint8Array|Int8Array};
const raw=v as unknown as Raw,context={marker:42};
class Result{constructor(readonly value:number,readonly index:number){}get valueOf():()=>number{console.log('get',this.index);return()=>{console.log('convert',this.index);if(this.index<2)alias.setUint8(3+this.index,255);return this.value+256;};}}
const out=raw.map(function(this:typeof context,...args:[number,number,Uint8Array|Int8Array]):unknown{console.log('callback',args[0],args[1],args[2]===v,this===context,args.length);return new Result(args[0],args[1]);},context);
const sentinel={};let calls=0;
class Poison extends Int8Array{override get length():number{throw sentinel;}override get buffer():ArrayBuffer{throw sentinel;}override map():Uint8Array|Int8Array{throw sentinel;}}
const p=new Poison([255,128,1]),mapped=method.call(p,(value,index,array)=>{console.log('poison',index,array===p);return value+1;});
console.log('poison output',join.call(mapped),mapped[0],mapped[1],mapped[2]);

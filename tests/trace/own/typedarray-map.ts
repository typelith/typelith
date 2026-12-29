const u=new Uint8Array([0,127,128,255]),s=new Int8Array(u.buffer);
const unsigned=u.map(value=>value+130),signed=s.map(value=>value+130);
console.log(unsigned instanceof Uint8Array,signed instanceof Int8Array,unsigned.join(),signed.join(),u.join());
if(unsigned instanceof Uint8Array)console.log('unsigned',unsigned[0],unsigned.at(-1));
if(signed instanceof Int8Array)console.log('signed',signed[0],signed.reduce((a,b)=>a+b));
console.log(unsigned.buffer!==u.buffer,signed.buffer!==s.buffer,unsigned.byteOffset,signed.byteOffset);
const backing=new ArrayBuffer(7),v=new Int8Array(backing,2,3),alias=new DataView(backing);
alias.setUint8(2,1);alias.setUint8(3,2);alias.setUint8(4,3);
type Raw={map(callback:unknown,thisArg?:unknown):Uint8Array|Int8Array};
const raw=v as unknown as Raw;
class Result{constructor(readonly value:number,readonly index:number){}get valueOf():()=>number{console.log('get',this.index);return()=>{console.log('convert',this.index);if(this.index<2)alias.setUint8(3+this.index,255);return this.value+256;};}}
const out=raw.map((...args:[number,number,Uint8Array|Int8Array]):unknown=>{console.log('callback',args[0],args[1],args[2]===v,args.length);return new Result(args[0],args[1]);});
console.log('mapped',out.join(),v.join());
const sentinel={};let calls=0;
class ThrowResult{valueOf():number{throw sentinel;}}
try{raw.map(()=>{calls++;return new ThrowResult();});}catch(e){console.log('throw',e===sentinel,calls);}
const empty=new Uint8Array(0),copy=empty.map(()=>{throw sentinel;});console.log('empty',copy.length,copy!==empty,copy.buffer!==empty.buffer);
try{(empty as unknown as Raw).map(null);}catch(e){console.log('callable',e instanceof TypeError);}

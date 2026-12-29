const u=new Uint8Array([0,127,128,255]),s=new Int8Array(u.buffer);
const unsigned=u.filter(v=>v>127),signed=s.filter(v=>v<0);
console.log(unsigned instanceof Uint8Array,signed instanceof Int8Array,unsigned.join(),signed.join(),u.join());
if(unsigned instanceof Uint8Array)console.log('unsigned',unsigned[0],unsigned.at(-1));
if(signed instanceof Int8Array)console.log('signed',signed[0],signed.reduce((a,b)=>a+b));
console.log(unsigned.buffer!==u.buffer,signed.buffer!==s.buffer,unsigned.byteOffset,signed.byteOffset);
const buffer=new ArrayBuffer(7),v=new Int8Array(buffer,2,3),alias=new DataView(buffer);
alias.setUint8(2,1);alias.setUint8(3,2);alias.setUint8(4,3);
const out=v.filter((...args:[number,number,Uint8Array|Int8Array]):unknown=>{console.log('predicate',args[0],args[1],args[2]===v,args.length);alias.setUint8(2+args[1],42);if(args[1]<2)alias.setUint8(3+args[1],255);return true;});
console.log('captured',out.join(),v.join());
const sentinel={};let calls=0;
try{v.filter((_value,index)=>{calls++;if(index===1)throw sentinel;return true;});}catch(e){console.log('throw',e===sentinel,calls);}
const empty=new Uint8Array(0),copy=empty.filter(()=>{throw sentinel;});console.log('empty',copy.length,copy!==empty,copy.buffer!==empty.buffer);
type Raw={filter(callback:unknown):Uint8Array|Int8Array};
try{(empty as unknown as Raw).filter(null);}catch(e){console.log('callable',e instanceof TypeError);}
class Truth{valueOf():number{throw sentinel;}}
console.log('truth',v.filter(()=>new Truth()).join());

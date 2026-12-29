const u=new Uint8Array([255,2,128,10,0]),s=new Int8Array([255,2,128,10,0]);
const us=u.toSorted(),ss=s.toSorted();
console.log(us instanceof Uint8Array,ss instanceof Int8Array,us.join(),ss.join(),u.join(),s.join());
if(us instanceof Uint8Array)console.log('unsigned',us[0],us.at(-1));
if(ss instanceof Int8Array)console.log('signed',ss[0],ss.reduce((a,b)=>a+b));
console.log(us.buffer!==u.buffer,ss.buffer!==s.buffer,us.byteOffset,ss.byteOffset);
const x=new Int8Array([3,1,2]);let first=true;
const out=x.toSorted((a,b)=>{if(first){first=false;x[0]=99;x.sort((a,b)=>b-a);}return a-b;});
console.log('mutate',out.join(),x.join());
const sentinel={};
try{x.toSorted(()=>{x[0]=42;throw sentinel;});}catch(e){console.log('throw',e===sentinel,x.join());}
type Raw={toSorted(compare?:unknown):Uint8Array|Int8Array};
const raw=x as unknown as Raw;let gets=0,calls=0,protocol=true;
class Result{get valueOf():()=>number{gets++;return()=>{calls++;x[2]=100;return NaN;};}}
const result=raw.toSorted((...args:[number,number]):unknown=>{protocol=protocol&&args.length===2;return new Result();});
console.log('convert',gets===calls,gets>0,protocol,result.join(),x.join());
const empty=new Uint8Array(0),copy=empty.toSorted();console.log('empty',copy!==empty,copy.buffer!==empty.buffer,copy.length);
try{(empty as unknown as Raw).toSorted(null);}catch(e){console.log('invalid',e instanceof TypeError);}

const u=new Uint8Array([255,2,128,10,0]),s=new Int8Array([255,2,128,10,0]);
console.log(u.sort()===u,u.join(),s.sort()===s,s.join());
console.log(s.sort((a,b)=>b-a)===s,s.join());
const large=new Uint8Array([9,8,7,6,5,4,3,2,1,0,13,12,11,10,15,14]);
large.sort((a,b)=>(a%3)-(b%3));console.log('stable',large.join());
const x=new Int8Array([3,1,2]);let first=true;
x.sort((a,b)=>{if(first){first=false;x[0]=99;x.sort((c,d)=>d-c);}return a-b;});console.log('reenter',x.join());
const sentinel={};
try{x.sort(()=>{x[0]=42;throw sentinel;});}catch(e){console.log('throw',e===sentinel,x.join());}
type Raw={sort(compare?:unknown):unknown};
const raw=x as unknown as Raw;
let gets=0,calls=0,protocol=true;
class Result { get valueOf():()=>number { gets++;return()=>{calls++;x[2]=100;return NaN;}; } }
class ThrowResult { get valueOf():()=>number { throw sentinel; } }
raw.sort((...args:[number,number]):unknown=>{protocol=protocol&&args.length===2;return new Result();});
console.log('result',gets===calls,gets>0,protocol,x.join());
try{raw.sort(()=>new ThrowResult());}catch(e){console.log('conversion throw',e===sentinel,x.join());}
const empty=new Uint8Array(0) as unknown as Raw;
try{empty.sort(null);}catch(e){console.log('empty',e instanceof TypeError);}
const a=[10,2,1];a.sort();console.log('array lexical',a.join());
const b=[9,8,7,6,5,4,3,2,1];b.sort((a,b)=>a-b);console.log('array numeric',b.join());

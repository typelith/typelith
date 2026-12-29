// The dynamic-`this` probes split out of typedarray-slice.ts (a method taken as a value and called with a foreign or non-typed-array receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer = new ArrayBuffer(7);
const u=new Uint8Array(buffer,1,5),s=new Int8Array(buffer,1,5);
for(let i=0;i<5;i++)u[i]=126+i;
let seen='';
class BeginSlice {valueOf():number{seen+='begin ';u[0]=255;return 0;}}
const slice=u.slice;
const cross=slice.call(s,0,2);console.log(cross instanceof Int8Array,[...cross]);
seen='';function argument():unknown{seen+='expression ';return new BeginSlice();}
try{slice.call({},argument());}catch(e){console.log((e as Error).name,seen);}

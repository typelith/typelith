// The dynamic-`this` probes split out of typedarray-reverse.ts (methods taken as values and called with foreign or non-typed-array receivers);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer=new ArrayBuffer(8),all=new Uint8Array(buffer),u=new Uint8Array(buffer,1,5),s=new Int8Array(buffer,1,5);
for(let i=0;i<all.length;i++)all[i]=125+i;
console.log(u.reverse()===u,[...u],[...s],[...all]);
const reverse=u.reverse,cross:Int8Array=reverse.call(s);console.log(cross===s,[...s],[...all]);
const fromSigned=s.reverse;console.log(fromSigned.call(u)===u,[...u]);
try{reverse.call({});}catch(e){console.log((e as Error).name);}

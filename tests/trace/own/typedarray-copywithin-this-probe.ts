// The dynamic-`this` probes split out of typedarray-copywithin.ts (a method taken as a value and called with a foreign receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer = new ArrayBuffer(8);
const u = new Uint8Array(buffer, 1, 6), s = new Int8Array(buffer, 1, 6);
for (let i=0;i<6;i++) u[i]=125+i;
let seen='';
class Target { valueOf(): number { seen+='target '; return 9; } }
const copy=u.copyWithin;
console.log(copy.call(s,1,0,3)===s,[...s]);
seen='';function argument():unknown{seen+='expression ';return new Target();}
try{copy.call({},argument(),0);}catch(e){console.log((e as Error).name,seen);}

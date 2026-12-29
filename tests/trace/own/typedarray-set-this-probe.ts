// The dynamic-`this` probes split out of typedarray-set.ts (a method taken as a value and called with a foreign or non-typed-array receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer=new ArrayBuffer(8),u=new Uint8Array(buffer),s=new Int8Array(buffer);
let seen='';const source:unknown[]=[];
class FirstSet {valueOf():number{seen+='first ';source[1]=258;return 257;}}
class OffsetSet {valueOf():number{seen+='offset ';return 1;}}
const borrowed=u.set;console.log(borrowed.call(s,[255,128]),s[0],s[1]);
seen='';function offsetArgument():unknown{seen+='expression ';return new OffsetSet();}
try{borrowed.call({},[],offsetArgument());}catch(e){console.log((e as Error).name,seen);}

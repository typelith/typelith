// The dynamic-`this` probes split out of typedarray-search.ts (methods taken as values and called with foreign, overriding or non-typed-array receivers);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer=new ArrayBuffer(9),u=new Uint8Array(buffer,2,5),s=new Int8Array(buffer,2,5);u.set([0,127,128,255,0]);
const includes=u.includes,indexOf=u.indexOf,lastIndexOf=u.lastIndexOf,signedLast=s.lastIndexOf;
console.log('borrow signed',includes.call(s,-1),indexOf.call(s,-1),lastIndexOf.call(s,-1),lastIndexOf.call(s,255));
console.log('borrow unsigned',signedLast.call(u,255),signedLast.call(u,-1));
let seen='';const sentinel=new Error('sentinel');
class SearchNeedle {valueOf():number{seen+='unexpected search ';throw sentinel;}toString():string{throw sentinel;}}
class SearchFrom {valueOf():number{seen+='from ';u[0]=8;return 0;}}
const needle=new SearchNeedle();
class ThrowFrom {valueOf():number{seen+='throw ';throw sentinel;}}
class PoisonSearch extends Int8Array {
 override get length():number{throw new Error('poison');}
 override get buffer():ArrayBuffer{throw new Error('poison');}
 override includes(search:unknown,from?:unknown):boolean{throw new Error('poison');}
 override indexOf(search:unknown,from?:unknown):number{throw new Error('poison');}
 override values():TypedArrayIterator<number>{throw new Error('poison');}
 get __bytes():number{throw new Error('poison');}
 get __size():number{throw new Error('poison');}
}
const poison=new PoisonSearch(3);poison.set([-1,0,-1]);
console.log('private',includes.call(poison,-1),indexOf.call(poison,-1),lastIndexOf.call(poison,-1));
seen='';
function searchArgument():unknown{seen+='search expression ';return needle;}
function fromArgument():unknown{seen+='from expression ';return new SearchFrom();}
try{lastIndexOf.call({},searchArgument(),fromArgument());}catch(e){console.log('brand',(e as Error).name,seen);}
seen='';try{lastIndexOf.call(null,0,new ThrowFrom());}catch(e){console.log('brand null',(e as Error).name,seen);}

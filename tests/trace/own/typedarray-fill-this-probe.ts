// The dynamic-`this` probes split out of typedarray-fill.ts (a method taken as a value and called with a foreign receiver);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const buffer=new ArrayBuffer(8),u=new Uint8Array(buffer,1,5),s=new Int8Array(buffer,1,5);
const fill=u.fill,cross:Int8Array=fill.call(s,257,1,3);
console.log(cross===s,[...s]);
const reverseBorrow=s.fill;console.log(reverseBorrow.call(u,-1,0,1)===u,[...u]);
let seen='';
class FillValue {valueOf():number{seen+='value ';return -1;}}
class FillStart {valueOf():number{seen+='start ';u[0]=7;return 2;}}
class FillEnd {valueOf():number{seen+='end ';u[4]=8;return 4;}}
seen='';function fillArgument():unknown{seen+='expression ';return new FillValue();}
try{fill.call({},fillArgument(),new FillStart(),new FillEnd());}catch(e){console.log((e as Error).name,seen);}

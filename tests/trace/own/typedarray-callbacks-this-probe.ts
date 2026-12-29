// The dynamic-`this` probes split out of typedarray-callbacks.ts (methods taken as values and called with foreign, overriding or non-typed-array receivers, this-typed callbacks with a thisArg, a bound this);
// the front end rejects them, so they are their own program, approved in tests/expect-reject.txt.
const unsigned=new Uint8Array(new ArrayBuffer(9),2,4),signed=new Int8Array(unsigned.buffer,2,4);
unsigned.set([0,127,128,255]);
const at=unsigned.at;
console.log("cross at",at.call(signed,2));
let seen="";
class Index { valueOf():number {seen+="index,";unsigned[0]=255;return 0;} }
const context={id:1};
const every=unsigned.every;
console.log("cross every",every.call(signed,function(this:unknown,value,index,array){console.log("every",this===context,value,index,array===signed,array[index],array.at(index));return true;},context));
const some=signed.some;
console.log("cross some",some.call(unsigned,(value,index,array)=>{console.log("some",value,index,array===unsigned,array[index]);return index===2;}));
const each=unsigned.forEach;
console.log("cross each",each.call(signed,function(this:unknown,...args:[number,number,Uint8Array|Int8Array]){console.log("each",this===undefined,args.length,args[0],args[1],args[2]===signed);}));
class Poison extends Int8Array {
 override get length():number{throw new Error("length");}
 override get buffer():ArrayBuffer{throw new Error("buffer");}
 override at():number|undefined{throw new Error("at");}
 override every():boolean{throw new Error("every");}
 override some():boolean{throw new Error("some");}
 override forEach():void{throw new Error("each");}
}
const poison=new Poison([255,128,1]);
console.log("poison at",at.call(poison,0));
each.call(poison,(value,index,array)=>console.log("poison each",value,index,array===poison));
const sentinel=new Error("sentinel");
const rawEvery=every as unknown as (this:unknown,callback:unknown)=>boolean;
try{rawEvery.call({},()=>{throw sentinel;});}catch(error){console.log("brand error");}
for(const token of [undefined,null,0,7,"text",true,context]) {
 console.log("strict this",new Uint8Array(1).every(function(this:unknown){return this===token;},token));
}
const bound=function(this:unknown,...args:unknown[]):boolean {console.log("bound",this===context,args.length,args[0],args[3]===unsigned);return true;}.bind(context,"prefix");
console.log("bound every",unsigned.every(bound,{}));
seen="";
function indexExpression():Index {seen+="expr,";return new Index();}
try{at.call({},indexExpression());}catch(error){console.log("at brand",seen);}

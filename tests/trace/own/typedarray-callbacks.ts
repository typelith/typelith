const unsigned=new Uint8Array(new ArrayBuffer(9),2,4),signed=new Int8Array(unsigned.buffer,2,4);
unsigned.set([0,127,128,255]);
for(const index of [undefined,null,NaN,Infinity,-Infinity,-5,-4,-1,-0.9,-0,0,1,3,4,"-1","bad"]) console.log("at",unsigned.at(index),signed.at(index));
console.log("cross at",signed.at(2));
let seen="";
class Index { valueOf():number {seen+="index,";unsigned[0]=255;return 0;} }
console.log(unsigned.at(new Index()),seen);
seen="";console.log(new Uint8Array(0).at(new Index()),seen);
console.log("cross every",signed.every((value,index,array)=>{console.log("every",value,index,array===signed,array[index],array.at(index));return true;}));
console.log("cross some",unsigned.some((value,index,array)=>{console.log("some",value,index,array===unsigned,array[index]);return index===2;}));
console.log("cross each",signed.forEach((...args:[number,number,Uint8Array|Int8Array])=>{console.log("each",args.length,args[0],args[1],args[2]===signed);}));
const alias=new DataView(unsigned.buffer);
unsigned.set([1,2,3,4]);
unsigned.forEach((value,index,array)=>{console.log("write",value,index,array===unsigned);if(index===0)alias.setUint8(3,255);});
const truth:unknown[]=[undefined,null,false,true,-0,NaN,1,"","0",{},[]];
for(const value of truth){let count=0;console.log("truth every",signed.every(()=>{count++;return value;}),count);count=0;console.log("truth some",signed.some(()=>{count++;return value;}),count);}
const sentinel=new Error("sentinel");
try{signed.every(()=>{throw sentinel;});}catch(error){console.log("same error",error===sentinel);}
type Raw={every(callback:unknown):boolean;some(callback:unknown):boolean;forEach(callback:unknown):void};
for(const callback of [undefined,null,0,"",{}]){try{(new Uint8Array(0) as unknown as Raw).every(callback);}catch(error){console.log("empty callback error");}}
const empty=new Uint8Array(0);
console.log("empty results",empty.every(()=>{throw sentinel;}),empty.some(()=>{throw sentinel;}),empty.forEach(()=>{throw sentinel;}));
for(const callback of [undefined,null,0,"",{}]) {
 try{(empty as unknown as Raw).some(callback);}catch(error){console.log("empty some error");}
 try{(empty as unknown as Raw).forEach(callback);}catch(error){console.log("empty each error");}
}
class ThrowIndex { valueOf():number {throw sentinel;} }
try{empty.at(new ThrowIndex());}catch(error){console.log("empty at same error",error===sentinel);}

function explicitUnion(value:number,index:number,array:Uint8Array|Int8Array):boolean {console.log("explicit union",array===signed,array[index]===value);return true;}
console.log("explicit result",signed.every(explicitUnion));

function narrowUnsigned(value:number,index:number,array:Uint8Array):boolean {console.log("same unsigned",array===unsigned,array[index]===value);return true;}
function narrowSigned(value:number,index:number,array:Int8Array):boolean {console.log("same signed",array===signed,array[index]===value);return true;}
console.log("same brand narrow",unsigned.every(narrowUnsigned),signed.every(narrowSigned));

const buffer=new ArrayBuffer(8),u=new Uint8Array(buffer),s=new Int8Array(buffer);
for(let i=0;i<8;i++)u[i]=126+i;
console.log(u.set(s.subarray(0,5),2),[...u]);
console.log(s.set(u.subarray(2,7),0),[...s]);
let seen='';const source:unknown[]=[];
class FirstSet {valueOf():number{seen+='first ';source[1]=258;return 257;}}
class OffsetSet {valueOf():number{seen+='offset ';return 1;}}
source.push(new FirstSet(),9);
const target=new Uint8Array(4);target.set(source as unknown as number[],new OffsetSet());console.log([...target],seen);
class ThrowSet {valueOf():number{seen+='throw ';throw new Error('sentinel');}}
seen='';const partial:unknown[]=[255,new ThrowSet(),3];
try{target.set(partial as unknown as number[]);}catch(e){console.log((e as Error).message,[...target],seen);}
seen='';class FarOffset {valueOf():number{seen+='offset ';return 9;}}
try{target.set(source as unknown as number[],new FarOffset());}catch(e){console.log((e as Error).name,seen);}
console.log(s.set([255,128]),s[0],s[1]);
class PoisonSet extends Int8Array{override get length():number{throw new Error('poison');}override values():TypedArrayIterator<number>{throw new Error('poison');}}
const poison=new PoisonSet(buffer,0,2);target.set(poison);console.log([...target]);
const shrinking:unknown[]=[];
class ShrinkSet {valueOf():number{shrinking.length=0;return 7;}}
shrinking.push(new ShrinkSet(),8,8);target.set([9,9,9,9]);target.set(shrinking as unknown as number[]);console.log([...target]);

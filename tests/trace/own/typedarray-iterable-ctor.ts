let active:unknown[]=[];
class ArrayFirst {
 constructor(private shrink:boolean){}
 valueOf():number {console.log('array convert');if(this.shrink)active.length=0;else active[1]=258;return 257;}
}
function arraySource(shrink:boolean):number[]{active=[new ArrayFirst(shrink),9];return active as unknown as number[];}
console.log([...new Uint8Array(arraySource(false))]);
const setTarget=new Uint8Array(2);setTarget.set(arraySource(false));console.log([...setTarget]);
console.log([...new Int8Array(arraySource(true))]);
setTarget.set(arraySource(true));console.log([...setTarget]);
const likeTarget = new Uint8Array([9, 8, 7]);
// The ambient set declaration still limits sources to arrays and typed arrays.
const writer = likeTarget as unknown as { set(source: unknown, offset: number): void };
writer.set({ length: 2, 0: 257, 1: -1 }, 1);
if (likeTarget.join() !== "9,1,255") throw new Error("array-like set with offset");
class LaterReference {n=9;valueOf():number {return this.n;}}
const later=new LaterReference();
class FirstReference {valueOf():number {later.n=258;return 257;}}
console.log([...new Uint8Array([new FirstReference(),later] as unknown as number[])]);

const sentinel=new Error('sentinel');
class ItemValue {constructor(private i:number,private fail:boolean){}valueOf():number {console.log('convert',this.i);if(this.fail)throw sentinel;return this.i===0?257:-1;}}
class SourceResult {
 constructor(private i:number,private mode:number){}
 get done():boolean {console.log('done',this.i);if(this.mode===5)throw sentinel;return this.i===2;}
 get value():unknown {console.log('value',this.i);if(this.i===2)throw new Error('done value');if(this.mode===6)throw sentinel;return new ItemValue(this.i,this.mode===7);}
}
class SourceIterator {
 i=0;
 constructor(private mode:number){}
 get next(): (...args:unknown[])=>IteratorResult<unknown,unknown> {
  console.log('get next');if(this.mode===3)throw sentinel;
  return (...args:unknown[]):IteratorResult<unknown,unknown>=>{console.log('next',args.length);if(this.mode===4)throw sentinel;return new SourceResult(this.i++,this.mode);};
 }
 return():IteratorResult<unknown,unknown>{console.log('unexpected return');return {done:true,value:undefined};}
}
class IterableSource {
 constructor(private mode:number){}
 get [Symbol.iterator]():()=>Iterator<unknown,unknown> {
  console.log('get iterator');if(this.mode===1)throw sentinel;
  return ():Iterator<unknown,unknown>=>{console.log('call iterator');if(this.mode===2)throw sentinel;return new SourceIterator(this.mode);};
 }
 get length():number {throw new Error('unexpected length');}
}
for(let mode=0;mode<8;mode++){
 try{console.log('source',mode,[...new Int8Array(new IterableSource(mode) as unknown as Iterable<number>)]);}
 catch(e){console.log('source error',mode,e===sentinel);}
}
class SwapIterator {
 i=0;
 next:()=>IteratorResult<number>=()=>{
  console.log('original next');this.next=()=>{throw new Error('replacement next');};
  return this.i++===0?{done:false,value:257}:{done:true,value:undefined};
 };
}
class SwapSource {[Symbol.iterator]():Iterator<number>{return new SwapIterator();}}
console.log('swap',[...new Uint8Array(new SwapSource())]);

console.log('set default',[...new Uint8Array(new Set([1,257,255]))]);
function* generatorSource():Generator<number, number>{yield 257;yield -1;return 99;}
console.log('generator',[...new Int8Array(generatorSource())]);
const array=[257,255],copy=new Uint8Array(array);array[0]=9;copy[1]=7;console.log('independent',array,[...copy],copy.byteOffset);

// Checker diagnostics remain visible on these operations.
class SwapIterator {
 i=0;
 next:()=>IteratorResult<number>=()=>{
  console.log('original next');this.next=()=>{throw new Error('replacement next');};
  return this.i++===0?{done:false,value:257}:{done:true,value:undefined};
 };
}
class OverrideSet extends Set<number> {
 // Intentionally override the method with an accessor to exercise actual GetMethod.
 // @ts-ignore
 override get [Symbol.iterator]():()=>Iterator<number> {console.log('set override');return ()=>new SwapIterator();}
}
class OverrideMap extends Map<number,number> {
 // @ts-ignore
 override get [Symbol.iterator]():()=>Iterator<number> {console.log('map override');return ()=>new SwapIterator();}
}
console.log('set subclass',[...new Uint8Array(new OverrideSet([9]))]);
console.log('map subclass',[...new Int8Array(new OverrideMap([[1,2]]) as unknown as Iterable<number>)]);

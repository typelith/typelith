// Checker diagnostics remain visible on these operations.
const buffer=new ArrayBuffer(8),u=new Uint8Array(buffer,2,4),s=new Int8Array(buffer,2,4);
u[0]=255;u[1]=128;u[2]=1;u[3]=127;
let seen='';
class PoisonCopy extends Int8Array {
 override get length():number {seen+='length ';throw new Error('poison');}
 override get byteLength():number {seen+='byteLength ';throw new Error('poison');}
 override get byteOffset():number {seen+='byteOffset ';throw new Error('poison');}
 override get buffer():ArrayBuffer {seen+='buffer ';throw new Error('poison');}
 // Deliberately replace the standard method with an accessor to probe the internal-slot path.
 // @ts-ignore
 override get [Symbol.iterator]():()=>TypedArrayIterator<number> {seen+='iterator ';throw new Error('poison');}
}
class ExtraCopy {valueOf():number {seen+='convert ';throw new Error('extra');}}
function extraArgument():unknown {seen+='expression ';return new ExtraCopy();}
const poison=new PoisonCopy(buffer,2,2);
// Extra constructor arguments are evaluated but ignored for branded typed sources.
// @ts-ignore
const pc=new Uint8Array(poison,extraArgument(),extraArgument());
console.log(pc[0],pc[1],seen,ArrayBuffer.isView(pc));

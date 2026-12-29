const U=Uint8Array,I=Int8Array;
console.log(Uint8Array.BYTES_PER_ELEMENT,Int8Array.BYTES_PER_ELEMENT,U.BYTES_PER_ELEMENT,I.BYTES_PER_ELEMENT);
const u=new U(3),i=new I(2);
console.log(u.BYTES_PER_ELEMENT,i.BYTES_PER_ELEMENT,u.length,u.byteLength,i.length,i.byteLength);
class SubU extends Uint8Array{}
class SubI extends Int8Array{}
console.log(SubU.BYTES_PER_ELEMENT,SubI.BYTES_PER_ELEMENT,new SubU(0).BYTES_PER_ELEMENT,new SubI(1).BYTES_PER_ELEMENT);
class Shadow extends Int8Array{static override readonly BYTES_PER_ELEMENT:number=9;override readonly BYTES_PER_ELEMENT:number=7;}
const s=new Shadow(new ArrayBuffer(7),2,3);
s[0]=255;s[1]=128;s[2]=3;
console.log(Shadow.BYTES_PER_ELEMENT,s.BYTES_PER_ELEMENT,s.length,s.byteLength,s.byteOffset,s.join());
const reversed=s.toReversed();
console.log(reversed instanceof Int8Array,reversed instanceof Shadow,reversed.BYTES_PER_ELEMENT,reversed.length,reversed.byteLength,reversed.byteOffset,reversed.join());

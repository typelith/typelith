const buffer = new ArrayBuffer(7);
const u=new Uint8Array(buffer,1,5),s=new Int8Array(buffer,1,5);
for(let i=0;i<5;i++)u[i]=126+i;
const a:Uint8Array=u.slice(-4,-1),b:Int8Array=s.slice(-4,-1);
console.log([...a],[...b],a.buffer!==buffer,b.buffer!==buffer,a.byteOffset,b.byteOffset);
a[0]=7;b[1]=-3;console.log([...a],[...b],[...u]);
let seen='';
class BeginSlice {valueOf():number{seen+='begin ';u[0]=255;return 0;}}
class EndSlice {valueOf():number{seen+='end ';u[1]=254;return 2;}}
console.log([...s.slice(new BeginSlice(),new EndSlice())],seen);
const cross=s.slice(0,2);console.log(cross instanceof Int8Array,[...cross]);
class PoisonSlice extends Int8Array {override get length():number{throw new Error('poison');}override get buffer():ArrayBuffer{throw new Error('poison');}}
const poison=new PoisonSlice(buffer,1,5),copy=poison.slice(0,2);console.log(copy[0],copy[1]);
copy[0]=3;console.log(poison[0],copy[0]);

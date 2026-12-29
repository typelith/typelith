const buffer=new ArrayBuffer(8),u=new Uint8Array(buffer,2,4),s=new Int8Array(buffer,2,4);
u[0]=255;u[1]=128;u[2]=1;u[3]=127;
const uu:Uint8Array=new Uint8Array(u),us:Uint8Array=new Uint8Array(s);
const ss:Int8Array=new Int8Array(s),su:Int8Array=new Int8Array(u);
console.log([...uu],[...us],[...ss],[...su]);
console.log(uu.buffer!==buffer,us.buffer!==buffer,ss.buffer!==buffer,su.buffer!==buffer,uu.byteOffset,ss.byteOffset);
u[0]=7;uu[1]=9;ss[2]=-3;
console.log([...u],[...uu],[...us],[...ss],[...su]);
const emptyU=new Uint8Array(new Int8Array(0)),emptyS=new Int8Array(new Uint8Array(0));
console.log(emptyU.length,emptyS.length,emptyU.buffer!==emptyS.buffer);
class CopyChild extends Uint8Array {marker=3;}
const child=new CopyChild(s);console.log(child[0],child[1],child.marker,ArrayBuffer.isView(child),child.buffer!==buffer);

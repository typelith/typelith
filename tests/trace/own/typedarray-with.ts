const u = new Uint8Array([1,128,255]), s = new Int8Array(u.buffer);
const unsigned = u.with(-1,256), signed = s.with(0,255);
console.log(unsigned instanceof Uint8Array, signed instanceof Int8Array, unsigned.join(), signed.join());
if(unsigned instanceof Uint8Array) console.log('unsigned',unsigned[0],unsigned.at(-1));
if(signed instanceof Int8Array) console.log('signed',signed[0],signed.reduce((a,b)=>a+b));
console.log(unsigned.buffer !== u.buffer,signed.buffer !== s.buffer,unsigned.byteOffset,signed.byteOffset);
for(const index of [0,-0,-1,-3,-4,3,Infinity,-Infinity,NaN,1.9,-1.9]) {
 const seen:string[]=[];
 const ix={valueOf():number{seen.push('index');u[0]=10;return index;}};
 const value={valueOf():number{seen.push('value');u[1]=20;return 255;}};
 try { console.log('copy',u.with(Number(ix),Number(value)).join(),seen.join(),u.join()); }
 catch(e) { console.log('range',e instanceof RangeError,seen.join(),u.join()); }
}
const sentinel={};
try { u.with(Infinity,Number({valueOf():number{throw sentinel;}})); } catch(e) { console.log('value error',e===sentinel); }
let valueRead=false;
try { u.with(Number({valueOf():number{throw sentinel;}}),Number({valueOf():number{valueRead=true;return 0;}})); } catch(e) { console.log('index error',e===sentinel,valueRead); }
const empty=new Uint8Array(0),events:string[]=[];
try { empty.with(Number({valueOf():number{events.push('index');return 0;}}),Number({valueOf():number{events.push('value');return 0;}})); } catch(e) {console.log('empty',e instanceof RangeError,events.join());}

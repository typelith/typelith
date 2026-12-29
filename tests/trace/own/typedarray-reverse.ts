const buffer=new ArrayBuffer(8),all=new Uint8Array(buffer),u=new Uint8Array(buffer,1,5),s=new Int8Array(buffer,1,5);
for(let i=0;i<all.length;i++)all[i]=125+i;
console.log(u.reverse()===u,[...u],[...s],[...all]);
const cross:Int8Array=s.reverse();console.log(cross===s,[...s],[...all]);
console.log(u.reverse()===u,[...u]);
const empty=new Uint8Array(0),single=new Int8Array(1);single[0]=-1;
console.log(empty.reverse()===empty,empty.length,single.reverse()===single,single[0]);
class PoisonReverse extends Int8Array {
 override get length():number{throw new Error('poison');}
 override get buffer():ArrayBuffer{throw new Error('poison');}
 override fill(value:unknown,start?:unknown,end?:unknown):Uint8Array|Int8Array{throw new Error('poison');}
 override values():TypedArrayIterator<number>{throw new Error('poison');}
 get __size():number{throw new Error('poison');}
 get __bytes():number{throw new Error('poison');}
}
const poison=new PoisonReverse(buffer,1,4);console.log(poison.reverse()===poison,poison[0],poison[1],poison[2],poison[3]);
const data=new DataView(buffer);console.log(data.getUint8(1),data.getUint8(4));

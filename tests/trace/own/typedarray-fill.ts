const buffer=new ArrayBuffer(8),u=new Uint8Array(buffer,1,5),s=new Int8Array(buffer,1,5);
console.log(u.fill(255)===u,[...s]);
console.log(s.fill(128,-4,-1)===s,[...u],[...s]);
const cross:Int8Array=s.fill(257,1,3);
console.log(cross===s,[...s]);
console.log(u.fill(-1,0,1)===u,[...u]);
let seen='';
class FillValue {valueOf():number{seen+='value ';return -1;}}
class FillStart {valueOf():number{seen+='start ';u[0]=7;return 2;}}
class FillEnd {valueOf():number{seen+='end ';u[4]=8;return 4;}}
console.log(u.fill(new FillValue(),new FillStart(),new FillEnd())===u,[...u],seen);
seen='';const empty=new Uint8Array(0);
console.log(empty.fill(new FillValue(),new FillStart(),new FillEnd())===empty,empty.length,seen);
seen='';console.log(s.fill(new FillValue(),9,new FillEnd())===s,seen);
class PoisonFill extends Int8Array {
 override get length():number{throw new Error('poison');}
 override get buffer():ArrayBuffer{throw new Error('poison');}
 override set(source:Uint8Array|Int8Array|readonly number[],offset?:unknown):void{throw new Error('poison');}
 get __bytes():number{throw new Error('poison');}
}
const poison=new PoisonFill(3);console.log(poison.fill(255)===poison,poison[0],poison[2]);

class FillArgument {
  constructor(readonly position: number, readonly failAt: number) {}
  valueOf(): number {
    seen += this.position;
    if (this.position === this.failAt) throw fillError;
    return this.position === 0 ? 255 : this.position === 1 ? 0 : 3;
  }
}
const fillError = new Error('conversion');
for (let failAt = 0; failAt < 3; failAt++) {
  const bytes = new Uint8Array(3);
  seen = '';
  try {
    bytes.fill(new FillArgument(0, failAt), new FillArgument(1, failAt), new FillArgument(2, failAt));
  } catch (error) {
    console.log(error === fillError, seen, [...bytes]);
  }
}

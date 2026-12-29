const buffer = new ArrayBuffer(8);
const u = new Uint8Array(buffer, 1, 6), s = new Int8Array(buffer, 1, 6);
for (let i=0;i<6;i++) u[i]=125+i;
console.log(u.copyWithin(2,0,4)===u, [...u], [...s]);
console.log(s.copyWithin(0,2)===s, [...u], [...s]);
let seen='';
class Target { valueOf(): number { seen+='target '; return 9; } }
class Start { valueOf(): number { seen+='start '; return -3; } }
class End { valueOf(): number { seen+='end '; return -1; } }
console.log(u.copyWithin(new Target(),new Start(),new End())===u,seen);
console.log(s.copyWithin(1,0,3)===s,[...s]);
class PoisonCopy extends Uint8Array { override get length():number {throw new Error('poison');} }
const poison=new PoisonCopy(buffer,1,6);
console.log(poison.copyWithin(1,0,2)===poison,poison[0],poison[1]);
const normal:Uint8Array=u.copyWithin(0,0);console.log(normal===u);

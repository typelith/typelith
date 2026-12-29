const sentinel=new Error('sentinel');let reads=0;
class BadThen {
 get then():never {reads++;console.log('get then',reads);throw sentinel;}
}
function watch(p:Promise<unknown>,label:string):void {
 p.then(v=>{console.log(label,'fulfilled',v);},e=>{console.log(label,'rejected',e===sentinel);});
}
const a=Promise.resolve(new BadThen());console.log('resolve returned');watch(a,'resolve');
const b=new Promise<unknown>((resolve,reject)=>{resolve(new BadThen());reject(new Error('ignored'));throw new Error('ignored');});
console.log('ctor returned');watch(b,'ctor');
watch(Promise.resolve(1).then(()=>new BadThen()),'reaction');
class ResolveBad {
 then(resolve:(v:unknown)=>void,reject:(e:unknown)=>void):void {
  resolve(new BadThen());reject(new Error('ignored'));throw new Error('ignored');
 }
}
watch(Promise.resolve(new ResolveBad()),'thenable');
const external=Promise.withResolvers<unknown>();watch(external.promise,'external');
external.resolve(new BadThen());console.log('external returned');external.reject(new Error('ignored'));
watch(new Promise<unknown>(resolve=>{resolve(9);resolve(new BadThen());}),'first');
class PlainThen {get then():number {console.log('plain get');return 17;}}
const plain=new PlainThen();Promise.resolve(plain).then(v=>{console.log('plain identity',v===plain);});
console.log('synchronous done');

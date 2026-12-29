// @deviation: #1 — Checks the receiver at method entry.
let effects=0,receivers=0,args=0;
function arg():number{args++;return 1;}
class F{get fn(): (x:number)=>number {effects++;return (x:number)=>x+1;}get boom(): (x:number)=>number {effects++;throw 1;}test():void{try{this.boom(arg());}catch{console.log('boom');}}}
const f=new F();console.log(f.fn(arg()));f.test();
try{(f.test as (this:unknown)=>void).call(null);}catch{console.log('null test');}

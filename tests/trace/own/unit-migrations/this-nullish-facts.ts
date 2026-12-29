// @deviation: #1 — Checks the function cast before evaluating its arguments.
let events='';function arg():number{events+='arg ';return 1;}function badArg():number{events+='throwArg ';throw 2;}
class C{
 a(x=0):number{events+='a ';return x;} b(x=0):number{events+='b ';return x;}
 straight():void{this.a();this.b(arg());}
 short(f=false):void{f&&this.a();this.b(arg());}
 branch(f=false):void{if(f)this.a();this.b(arg());}
 loop():void{for(let i=0;i<0;i++)this.a();this.b(arg());}
 attempt():void{try{throw 1;}catch{}this.b(arg());}
 caughtGuard():void{try{this.a(arg());}catch{events+='caughtGuard ';}this.b(arg());}
 caughtGetter():void{try{this.boom(arg());}catch{events+='caughtGetter ';}this.b(arg());}
 caughtArg():void{try{this.a(badArg());}catch{events+='caughtArg ';}this.b(arg());}
 get fn(): (x:number)=>number {events+='get ';return (x:number)=>x;}
 get bad(): unknown {events+='bad ';return 1;}
 get boom(): (x:number)=>number {events+='boom ';throw 1;}
 getter():void{this.a();console.log(this.fn(arg()));try{(this.bad as (x:number)=>number)(arg());}catch{events+='caught ';}try{this.boom(arg());}catch{events+='caught ';}}
}
const c=new C();c.straight();c.getter();c.caughtGetter();c.caughtArg();console.log(events);events='';
function run(f:(this:C)=>void):void{try{(f as (this:unknown)=>void).call(null);}catch{console.log('null',events);events='';}try{(f as (this:unknown)=>void).call(undefined);}catch{console.log('undefined',events);events='';}}
run(c.straight);run(c.short);run(c.branch);run(c.loop);run(c.attempt);run(c.caughtGuard);run(c.caughtArg);
c.short(false);c.branch(true);console.log(events);

// @deviation: #1 — Checks the function cast before evaluating its arguments.
let events='';function arg():number{events+='arg ';return 2;}
class C{
 field=1;items:number[]=[3];
 get first():number{events+='first ';return 1;}
 get boom():number{events+='boom ';throw 1;}
 get fn():(n:number)=>number{events+='getfn ';return (n:number)=>n+1;}
 get raw():unknown{events+='raw ';return 1;}
 read():void{this.first;console.log('read',this.field);}
 virtual():void{this.field;console.log('virtual',this.first);}
 short(f=false):void{f&&this.first;console.log('short',this.field);}
 conditional(f=false):void{f?this.first:0;console.log('conditional',this.field);}
 branch(f=false):void{if(f)this.first;console.log('branch',this.field);}
 converted():void{(+this as unknown as {missing:unknown}).missing;console.log('converted',this.field);}
 loop():void{for(let i=0;i<0;i++)this.first;console.log('loop',this.field);}
 label(f=true):void{L:{if(f)break L;this.first;}console.log('label',this.field);}
 caught():void{try{this.boom;}catch{events+='caught ';}console.log('caught read',this.field);}
 length():void{this.first;console.log('length',this.items.length);}
 call():void{this.first;console.log('call',this.fn(arg()));try{(this.raw as (n:number)=>number)(arg());}catch{events+='noncallable ';}}
 other():void{this.first;console.log('other',other().field);}
 make():(this:C)=>number{this.first;return function(this:C){this.field;return this.field;};}
 arrow():()=>number{this.first;return ()=>this.field;}
}
class D extends C{override get first():number{events+='derived ';return 2;}}
let holeC:C;function fill(c:C):void{holeC=c;}
function other():C{events+='other ';return holeC;}
const c=new C();c.read();c.call();c.caught();c.virtual();new D().virtual();
function run(f:(this:C)=>void):void{try{(f as (this:unknown)=>void).call(null);}catch{console.log('null',events);events='';}try{(f as (this:unknown)=>void).call(undefined);}catch{console.log('undefined',events);events='';}}
console.log('events',events);events='';run(c.read);run(c.short);run(c.conditional);run(c.branch);run(c.converted);run(c.loop);run(c.label);run(c.caught);
try{c.other();}catch{console.log('other null',events);events='';}
const f=c.make();try{(f as (this:unknown)=>void).call(null);}catch{console.log('lifted null',events);events='';}
console.log('arrow',c.arrow().call(null),events);

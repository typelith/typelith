let log='';
interface View { m(x:number):number; }
const body=function(this:unknown,x:number):number {log+='call ';return (this as {tag:number}).tag+x;};
class Getter { tag=10; get m(): (x:number)=>number {log+='get ';return body;} }
class Child extends Getter {}
class Method { tag=20; m(x:number):number {log+='method ';return this.tag+x;} }
class Field { tag=30; m:(x:number)=>number=body; }
class UndefinedGetter {get m():unknown {log+='undefined ';return undefined;}}
class NumberGetter {get m():unknown {log+='number ';return 17;}}
class ThrowGetter {get m():unknown {log+='throw ';throw new Error('getter');}}
class SetterOnly {set m(v:unknown) {log+='set ';}}
let selected:View=new Method();
function receiver():View {log+='recv ';return selected;}
function arg():number {log+='arg ';selected=new Method();return 7;}
function run(v:View):void {selected=v;log='';try {console.log(receiver().m(arg()));}catch(e){console.log((e as Error).name);}console.log(log);}
run(new Getter());run(new Child());run(new Method());run(new Field());
run(new UndefinedGetter() as unknown as View);run(new NumberGetter() as unknown as View);
run(new ThrowGetter() as unknown as View);run(new SetterOnly() as unknown as View);
function union(v:Getter|Method):number {return v.m(arg());}
log='';console.log(union(new Child()),log);log='';console.log(union(new Method()),log);
class Plain { m(x:number):number {return x+1;} }
function direct(v:Plain):number{return v.m(1);}
console.log(direct(new Plain()));

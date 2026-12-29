// Checker diagnostics remain visible on these operations.
let log='';
interface View { m(x:number):number; }
const body=function(this:unknown,x:number):number {log+='call ';return (this as {tag:number}).tag+x;};
class Getter { tag=10; get m(): (x:number)=>number {log+='get ';return body;} }
class Method { tag=20; m(x:number):number {log+='method ';return this.tag+x;} }
class OverrideGetter extends Method {
 // @ts-ignore: JS permits an accessor overriding a prototype method
 override get m(): (x:number)=>number {log+='override ';return body;}
}
class OverrideMethod extends Getter {
 // @ts-ignore: JS permits a method overriding a prototype accessor
 override m(x:number):number {log+='overrideMethod ';return this.tag+x;}
}
let selected:View=new Method();
function receiver():View {log+='recv ';return selected;}
function arg():number {log+='arg ';selected=new Method();return 7;}
function run(v:View):void {selected=v;log='';try {console.log(receiver().m(arg()));}catch(e){console.log((e as Error).name);}console.log(log);}
run(new OverrideGetter());run(new OverrideMethod());

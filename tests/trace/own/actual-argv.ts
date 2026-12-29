const context = {tag:'original'};
const other = {tag:'other'};
const rest = function(this:unknown,...xs:unknown[]):unknown[] {
  console.log((this as {tag:string}).tag,xs.length,xs[0],xs[1],xs[2]); return xs;
};
const optional = rest as unknown as (this:unknown,value?:unknown)=>unknown;
optional.call(context); optional.call(context,undefined); optional.call(context,7);
const erased = rest as unknown as (this:unknown,...xs:unknown[])=>unknown[];
let spread:unknown[]=[];erased.call(context,...spread);spread=[1,undefined,3];erased.call(context,...spread);
const returned=erased.apply(context,spread);returned[0]=99;console.log('original array',spread[0]);
const prefixed = function(this:unknown,head:unknown=5,...xs:unknown[]):unknown {
  console.log('prefix',(this as {tag:string}).tag,head,xs.length,xs[0],xs[1]); return head;
};
console.log('length',prefixed.length);
const rawPrefix=prefixed as unknown as (this:unknown,...xs:unknown[])=>unknown;
rawPrefix.call(context);rawPrefix.call(context,undefined);rawPrefix.call(context,8,undefined,9);
const fixed=function(this:unknown,a:unknown,b?:unknown):unknown{console.log('fixed',(this as {tag:string}).tag,a,b);return a;};
const rawFixed=fixed as unknown as (this:unknown,...xs:unknown[])=>unknown;
function extra():unknown{console.log('extra');return 3;}
rawFixed.call(context);rawFixed.call(context,1,2,extra());
const bound=rawPrefix.bind(context,8);bound();bound(undefined);bound(9,10);
const twice=erased.bind(context,'a').bind(other,'b');twice();twice('c');
interface View {next(value?:unknown):unknown;}
class RestMethod {tag='method';next(...xs:unknown[]):unknown{console.log(this.tag,xs.length,xs[0]);return xs.length;}}
const view:View=new RestMethod();view.next();view.next(undefined);view.next(3);
const direct=new RestMethod();direct.next();direct.next(undefined);
let log='';interface Call {m(x:number):number;}
function first(x:number):number{log+='first ';return x+1;}
function second(x:number):number{log+='second ';return x+2;}
const concrete={m:first};const call:Call=concrete;
function arg():number{log+='arg ';concrete.m=second;return 7;}
console.log(call.m(arg()),log);
let receivers=0;
class Getter {
 tag='getter';get fn(): (this:unknown,...xs:unknown[])=>unknown {console.log('getter');return rest;}
}
let selected=new Getter();
function receiver():Getter{receivers++;return selected;}
function replace():unknown{selected=new Getter();selected.tag='replacement';return 1;}
receiver().fn(replace());console.log('receivers',receivers);
class ThrowGetter {get m():unknown{console.log('throw getter');throw new Error('get');}}
class BadGetter {get m():unknown{console.log('bad getter');return 1;}}
function argument():number{console.log('argument');return 0;}
try {(new ThrowGetter() as unknown as Call).m(argument());}catch(e){console.log((e as Error).name);}
try {(new BadGetter() as unknown as Call).m(argument());}catch(e){console.log((e as Error).name);}

let previous:unknown[]|undefined;
function make(n:number):(this:unknown,...xs:unknown[])=>unknown{return function(this:unknown,...xs:unknown[]):unknown{console.log('lift',n,xs.length,previous===xs,JSON.stringify(xs));previous=xs;return xs.length;};}
interface View{next(x?:unknown):unknown;}
class Base{next(x?:unknown):unknown{console.log('base',x);return x;}}
class Child extends Base{override next(...xs:unknown[]):unknown{console.log('override',this instanceof Child,xs.length,JSON.stringify(xs));return xs.length;}}
const v:View=new Child();const method=v.next;
const base:Base=new Child();const m=base.next;
const f=make(7);f();f();f(undefined);f(1,2);f(1,2,3);let args:unknown[]=[];f(...args);args=[undefined,3,4];f(...args);
const bound=f.bind(undefined,9);bound();bound(undefined);bound(1,2);
method.call(v);method.call(v,undefined);method.call(v,1);v.next();v.next(undefined);
class Getter{get fn():(this:unknown,...xs:unknown[])=>unknown{console.log('getter');return f;}}
(new Getter()).fn();(new Getter()).fn(undefined);(new Getter()).fn(1,2,3);
m.call(base);m.call(base,undefined);
console.log(Object.keys({value:1}).join(','));

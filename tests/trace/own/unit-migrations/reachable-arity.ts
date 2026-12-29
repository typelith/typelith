function wide(a:number,b:number,c:number,d:number,e:number,f:number,g:number,h:number):number{return a+h;}
function rest(a:number,b:number,c:number,d:number,e:number,f:number,g:number,h:number,...tail:unknown[]):unknown{return [a,h,tail.length,tail];}
function make(captured:number):(a:number,b:number,c:number,d:number,e:number,f:number,g:number,h:number)=>number{return (a,b,c,d,e,f,g,h)=>a+h+captured;}
class C{m(a:number,b:number,c:number,d:number,e:number,f:number,g:number,h:number):number{return a+h+3;}}
const w=wide as unknown as (...args:unknown[])=>unknown;const r=rest as unknown as (...args:unknown[])=>unknown;
const f=make(5);const c=new C();
console.log(w(1,2,3,4,5,6,7,8,99));console.log(JSON.stringify(r(1,2,3,4,5,6,7,8,undefined,10,11)));
console.log(f(1,2,3,4,5,6,7,8));console.log(c.m(1,2,3,4,5,6,7,8));
const bound=wide.bind(undefined,1,2,3);console.log(bound(4,5,6,7,8));

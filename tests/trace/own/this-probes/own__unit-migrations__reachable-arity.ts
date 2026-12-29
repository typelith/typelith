// The dynamic-`this` probes split out of reachable-arity.ts (a method taken as a value and called with `.call`);
function make(captured:number):(a:number,b:number,c:number,d:number,e:number,f:number,g:number,h:number)=>number{return (a,b,c,d,e,f,g,h)=>a+h+captured;}
class C{m(a:number,b:number,c:number,d:number,e:number,f:number,g:number,h:number):number{return a+h+3;}}
const f=make(5);const c=new C();const m=c.m;
console.log(m.call(c,1,2,3,4,5,6,7,8));
export {};

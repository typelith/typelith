function minimum(a:number,b:number):number { return Math.min(a,b); }
function maximum(a:number,b:number):number { return Math.max(a,b); }
function direct(a:number,b:number):void { console.log(minimum(a,b),maximum(a,b)); }
function spread(xs:number[]):void { console.log(Math.min(...xs),Math.max(...xs)); }
const values=[NaN,Infinity,-Infinity,0,-0,1,-1,0.2,1e100,-1e100];
for(const a of values)for(const b of values)direct(a,b);
let log="";
function arg(s:string,n:number):number { log+=s;return n; }
console.log(Math.min(arg("a",NaN),arg("b",2)),log);
log="";console.log(Math.max(arg("c",3),arg("d",NaN)),log);
console.log(Math.min(),Math.max(),Math.min(3),Math.max(3),Math.min(9,2,7),Math.max(9,2,7));
spread([]);spread([7,2]);spread([NaN,4,8]);
function indirect(f:(...xs:number[])=>number):void {console.log(f(7,2),f(NaN,3));}
indirect(Math.min);indirect(Math.max);
// Same method names on user objects must retain ordinary calls.
const custom={min(a:number,b:number):number{return a+b;},max(a:number,b:number):number{return a-b;}};
console.log(custom.min(7,2),custom.max(7,2));

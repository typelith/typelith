// @deviation: #1, #29 — reading hole throws, and the cast of undefined to an interface fails before the second try.
let args=0,receivers=0;
class C { m(x:number):number { return x; } }
let hole:C;
function receiver():C { receivers++; return hole; }
function fill(c:C):void { hole=c; }
function arg():number { args++; return 7; }
try { receiver().m(arg()); } catch(e) { console.log((e as Error).name,(e as Error).message); }
interface I { m(x:number):number; }
const missing=undefined as unknown as I;
try { missing.m(arg()); } catch(e) { console.log((e as Error).name,(e as Error).message); }
console.log(receivers,args);

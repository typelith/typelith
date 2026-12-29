// @deviation: #1 — Checks the function cast before evaluating its arguments.
let previous:unknown[]|undefined;
function rest(...xs:unknown[]):number{
 console.log('rest',xs.length,previous===xs,xs[0],xs[1]);previous=xs;return xs.length;
}
const erased=rest as unknown as (a?:unknown,b?:unknown)=>number;
erased();erased();erased(undefined);erased(7,9);
function prefixed(n=23,...xs:unknown[]):number{console.log('prefix',n,xs.length,xs[0]);return xs.length;}
const prefix=prefixed as unknown as (a?:unknown,b?:unknown)=>number;
prefix();prefix(undefined);prefix(3,5);
const value={v:31};
function echo(...xs:unknown[]):unknown{return xs[0];}
const alias=echo as unknown as (v:unknown)=>unknown;
console.log('alias',alias(value)===value);
let calls=0;
function fixed(n=41):number{calls++;return n;}
const fixedView=fixed as unknown as (...xs:unknown[])=>number;
console.log('fixed',fixedView(),fixedView(undefined),fixedView(7,8),calls);
console.log('fallback',fixedView(11,12,13),fixedView(...[17,18]));
const bound=erased.bind(undefined,19);bound();bound(undefined);
const nested=bound.bind(undefined,29);nested();
let side=0;
const bad:unknown={};
try{(bad as (a:number,b:number)=>number)(++side,++side);}catch(e){console.log('bad',(e as Error).name,side);}
let target=(x:number)=>x+1;
const first=target;
function replace():number{target=(x:number)=>x+100;return 2;}
console.log('callee',target(replace()),target===first);

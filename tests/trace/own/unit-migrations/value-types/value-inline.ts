class V { constructor(readonly x:number, readonly y:number) {} }
function select(v:V,n:number):V { if(n%2===0)return new V(v.y,v.x+1); return new V(v.x+2,v.y+3); }
function outer(v:V,n:number):V { return select(select(v,n),n+1); }
function run():number { let v=new V(1,2); for(let i=0;i<4;i++)v=outer(v,i); return v.x*100+v.y; }
console.log(run());
export {};

class V { constructor(readonly x:number, readonly y:number) {} }
function recur(v:V,n:number):V { if(n===0)return v; return recur(new V(v.y,v.x+1),n-1); }
const v=recur(new V(1,2),3); console.log(v.x,v.y);
export {};

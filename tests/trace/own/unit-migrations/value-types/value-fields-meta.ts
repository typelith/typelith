class V { constructor(readonly x:number,readonly y:number) {} }
class C { constructor(public v:V,public tail:number) {} }
const c=new C(new V(2,3),4); const o={v:new V(5,6),tail:7};
console.log(JSON.stringify(c.v),c.tail);
console.log(JSON.stringify(o.v),o.tail);
export {};

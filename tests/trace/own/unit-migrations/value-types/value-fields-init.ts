class V { constructor(readonly x:number,readonly y:number) {} }
class C { v:V; constructor() { observe(this); this.v=new V(2,3); observe(this); } }
function observe(c:C):void { console.log(JSON.stringify(c), JSON.stringify(c.v as unknown)); }
new C();
export {};

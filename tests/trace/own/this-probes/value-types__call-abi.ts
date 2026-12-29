// The dynamic-`this` probes split out of call-abi.ts (a method taken as a value and called with `.call`);
class V {
  constructor(readonly x: number, readonly y: number) {}
  plus(v: V): V { return new V(this.x + v.x, this.y + v.y); }
  total(): number { return this.x + this.y; }
}
function recur(v: V, n: number): V { if (n === 0) return v; return recur(v.plus(new V(1, 2)), n - 1); }
const v = recur(new V(1, 2), 4);
const method = v.plus;
const viaMethod = method.call(v, new V(10, 20));
console.log(viaMethod.x, viaMethod.y);
export {};

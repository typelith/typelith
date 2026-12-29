// StructuredClone copies a class instance into a plain object (as JS does); as `unknown` that is fine, but under the
// static type of the class the check at the call throws a TypeError (classes are nominal; JS returns the plain object).
class Pt {
  constructor(public x: number, public y: number) {}
  sum(): number { return this.x + this.y; }
}
const p = new Pt(1, 2);
const u = structuredClone(p as unknown);
console.log(JSON.stringify(u), u instanceof Pt);
const asPt = structuredClone(p);
console.log("not reached in ours", asPt.x);

// Taking a method using `this` of a literal class as a value: all objects share one static closure of the implementation (a registered subset deviation: in V8 each evaluation
// of the object literal makes new functions, `o1.get === o2.get` is false), so the expected output is in literal-method-identity.dev.expected.
function mk(v: number): { v: number; get(): number } {
  return {
    v,
    get(): number {
      return this.v;
    },
  };
}
const o1 = mk(1);
const o2 = mk(2);
const g1 = o1.get;
console.log(o1.get === o2.get, g1 === o1.get, g1.call(o2), o2.get());

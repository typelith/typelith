// The single source of run-time object members (TypeInfo.members): the runtime's own reads and ToPrimitive probing see the same
// members as the property table: a method of a literal class using this read through Object.values / entries gives the @lith_sclo method value, the static valueOf of a class value
// is found by Number(); the name of an anonymous class is the empty string.
const o = { a: 1, m(): number { return this.a; }, get g(): number { return this.a + 1; } };
const vs = Object.values(o);
console.log(vs.length, typeof vs[1]);
console.log((vs[1] as (this: unknown) => number).call(o));
for (const [k, v] of Object.entries(o)) console.log(k, typeof v);
class C {
  static valueOf(): number { return 42; }
}
console.log(Number(C), Number(C) + 1);
console.log(JSON.stringify((class {}).name), (class { static k = 1 }).name.length);
function local(): void {
  console.log(new (class { a = 1 })());
}
local();
const Named = class {};
console.log(Named.name);
class D {}
class E extends D {}
function isOf(x: unknown, k: typeof D): string {
  try {
    return String(x instanceof k);
  } catch (e) {
    return (e as Error).name + ": " + (e as Error).message;
  }
}
console.log(isOf(new E(), D), isOf(new D(), E), isOf(1, D));
const n = { n: 5, valueOf(): number { return this.n * 2; } };
console.log(Number(n), Object.keys(n).join());
// A throwing getter read by reflection (lithrt_object_get_own) propagates as a normal exception
const boom = { get x(): number { throw new Error("boom"); } };
try {
  console.log(Object.values(boom).length);
} catch (e) {
  console.log("caught", (e as Error).message);
}

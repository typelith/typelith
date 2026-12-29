// Built-in namespaces and class statics used as values: `Math` / `JSON` as opaque objects,
// static methods of runtime classes (`Promise.all`) as values, literal keys on classes and
// namespaces, `typeof` of a class, the class's own `name`.
console.log(Array.isArray(Math), Array.isArray(JSON), typeof Math, typeof JSON);
const pick = (i: number): unknown => (i === 0 ? Math : JSON);
console.log(pick(0) === Math, pick(1) === JSON, pick(0) === pick(1));
let o = JSON;
console.log(typeof o, o.stringify({ a: [1, 2] }));
console.log([1, 2].every(() => Math), [3].filter(() => JSON).length);

console.log(typeof Promise.all, typeof Promise.resolve, typeof Promise.reject, typeof Promise.race);
const resolve = Promise.resolve;
console.log(typeof resolve);

console.log(typeof Math["E"], Math["PI"] === Math.PI, Math["max"](3, 9));

class C {
  static 1(): string { return "one"; }
  static "two"(): string { return "two"; }
  static readonly field = 7;
  static named = C.name;
}
console.log(C[1](), C["two"](), C["field"], typeof C, C.name, C.named);

const Anon = class {
  static self = 0;
  static who(): string { return this.name; }
};
console.log(Anon.name, Anon.who(), typeof Anon);

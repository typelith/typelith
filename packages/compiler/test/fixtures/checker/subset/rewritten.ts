// A rule holds however the same thing is written: through an alias, a literal key, `satisfies`, a union, a parameter property, a
// default value, a shorthand property or an assignment pattern.
export {};

class C {
  n = 1;
  m(): number { return this.n; }
  plain(): number { return 1; }
  byDefault(v = this.n): number { return v; }
  byPattern({ v = this.n }: { v?: number }): number { return v; }
  ownThis(f = function (this: C) { return this.n; }): number { return f.call(new C()); }
}
const c = new C();

// a default value reads `this`
const byDefault = c.byDefault;
// @expect TSS1057
byDefault();
const byPattern = c.byPattern;
// @expect TSS1057
byPattern({});
console.log(byDefault.call(c));
const ownThis = c.ownThis;
ownThis();

// an alias, a key of a literal type, `satisfies`
const alias = c.m;
// @expect TSS1057
const typed: () => number = alias;
const key = "m";
const byKey = c[key];
// @expect TSS1057
byKey();
console.log(byKey.call(c), c[key]());
const checked = c.m satisfies () => number;
// @expect TSS1057
checked();
console.log((c.m satisfies () => number)());
const plainKey = "plain";
const plain = c[plainKey];
const typedPlain: () => number = plain;
console.log(typed(), typedPlain());

// every class of a union needs a target
class A { x = 1; }
class A2 extends A {}
class B { x = 2; }
function take(a: A | null): void { console.log(a?.x); }
function pass(v: A | B, w: B | null, ok: A | A2 | null): void {
  // @expect TSS1024
  take(v);
  // @expect TSS1024
  take(w);
  take(ok);
}
pass(new A(), null, new A2());

// a parameter property is a field
class Box<T> { constructor(public value: T) {} }
class Sealed<T> { constructor(readonly value: T) {} }
// @expect TSS1035
function widen(b: Box<string>): Box<string | number> { return b; }
function seal(b: Sealed<string>): Sealed<string | number> { return b; }
// @expect TSS1035
function inner(b: Sealed<Box<string>>): Sealed<Box<string | number>> { return b; }
console.log(widen(new Box("s")), seal(new Sealed("s")), inner(new Sealed(new Box("s"))));

// a brand member
type Id = number & { readonly 7: "id" };
type Name = string & { readonly brand: string };
type Indexed = string & { readonly "01": number };
export function index(s: Indexed): number {
  // @expect TSS1080
  return s["01"];
}
function read(id: Id, name: Name): void {
  // @expect TSS1080
  console.log(id[7]);
  let b = "", n = 0;
  // @expect TSS1080
  ({ brand: b } = name);
  ({ length: n } = name);
  console.log(b, n, name[0], id.toFixed(1));
}
read(3 as Id, "a" as Name);

// An assignment reads only the selected tuple slot, including after an elision.
export function tuple(t: [{ brand: number }, Name]): number {
  let value = 0, tag = "";
  [{ brand: value }] = t;
  // @expect TSS1080
  [, { brand: tag }] = t;
  console.log(tag);
  return value;
}

// every operator that stores its right operand is a sink, and so is `yield`
class P { x = 1; }
export function logical(s: Box<string>, w: Box<string | number> | undefined, p: P | undefined): void {
  // @expect TSS1035
  w ??= s;
  // @expect TSS1035
  w ||= s;
  // @expect TSS1035
  w &&= s;
  // @expect TSS1024
  p ??= { x: 2 };
}
export function* yielded(s: Box<string>): Generator<Box<string | number>> {
  // @expect TSS1035
  yield s;
}

// a generic alias of an object type has writable members, and every overload of a writer counts
type Cell<T> = { v: T };
class Sink<T> {
  put(k: boolean): void;
  put(v: T): void;
  put(_: boolean | T): void {}
}
// @expect TSS1035
export function cell(c: Cell<string>): Cell<string | number> { return c; }
// @expect TSS1035
export function overload(c: Sink<string>): Sink<string | number> { return c; }

// destructuring reads a member as the access does
class M { n = 1; m(): number { return this.n; } }
const own = { n: 1, get() { return this.n; }, a: 1 };
// @expect TSS1057
const { a, ...rest } = own;
// @expect TSS1067
const { assign } = Object;
// @expect TSS1063
const { get } = Reflect;
const { m } = new M();
// @expect TSS1057
m();
console.log(a, rest.n, assign, get);

// a literal key and a pattern write a method as `o.m =` does
const mm = new M();
// @expect TSS8001
mm["m"] = () => 2;
// @expect TSS8001
[mm.m] = [() => 3];

// every member of a union must take a computed key
export function keyed<K extends "length">(u: number[] | { length: number }, k: K): number {
  // @expect TSS8001
  return u[k];
}

// a shorthand names the value
// @expect TSS1015
export const holds = { Symbol };

// a suppression comment does not switch a rule off
export function ignored(list: P[]): P[] {
  // @expect TSS1024
  // @ts-ignore
  return list.concat({ x: 3 });
}

// `??`, `||` and `&&` pass an operand on, as `?:` passes an arm
export function either(m: Box<string> | undefined, w: Box<string | number>): void {
  // @expect TSS1035
  const a: Box<string | number> = m ?? w;
  // @expect TSS1035
  const b: Box<string | number> = m || w;
  const n: Box<string> = new Box("n");
  // @expect TSS1035
  const c: Box<string | number> = w && n;
  console.log(a, b, c);
}

// a `let` / `const` of a module-level loop or block is a local too: a class cannot capture it
for (let i = 0; i < 2; i++) {
  // @expect TSS1010
  class Looped { m(): number { return i; } }
  console.log(new Looped().m());
}
{
  const y = 5;
  // @expect TSS1010
  class Blocked { m(): number { return y; } }
  console.log(new Blocked().m());
  // what the class reads while it is being defined is no capture
  class Defined { static v = y; static { console.log(y); } }
  console.log(Defined.v);
  const key = "m";
  const Base = class { x = 1; };
  class Derived extends Base { [key](): number { return new Base().x; } }
  console.log(new Derived().m());
  class Ref { x = 2; }
  const Again = Ref;
  // @expect TSS1010
  class Uses { m(): number { return new Again().x; } }
  console.log(new Uses().m());
}

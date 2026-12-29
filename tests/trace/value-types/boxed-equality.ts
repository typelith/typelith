class Ref { constructor(public n: number) {} }
class V {
  constructor(readonly n: number, readonly s: string, readonly ref: Ref) {}
  sum(): number { return this.n + this.ref.n; }
}
class Nested { constructor(readonly a: V, readonly b: V) {} }
class Other { constructor(readonly n: number, readonly s: string, readonly ref: Ref) {} }
class Empty {}
function eq(a: unknown, b: unknown): boolean { return a === b; }
function ne(a: unknown, b: unknown): boolean { return a !== b; }
const ref = new Ref(4);
const a = new V(1, 'abc', ref);
const b = new V(1, 'a' + 'bc', ref);
const c = new V(1, 'abc', new Ref(4));
console.log(a === b, a !== b, a === c, a.sum());
console.log(eq(a as unknown, b as unknown), ne(a as unknown, b as unknown));
console.log(eq(a as unknown, new Other(1, 'abc', ref) as unknown));
const nan = new V(NaN, 'n', ref);
console.log(nan === nan, nan !== nan, eq(nan as unknown, nan as unknown));
console.log(new V(0, '', ref) === new V(-0, '', ref));
console.log(new Nested(a, b) === new Nested(b, a));
console.log(new Nested(nan, a) === new Nested(nan, a));
console.log(new Empty() === new Empty());
const vs = [a, nan];
console.log(vs.includes(b), vs.indexOf(b), vs.includes(nan), vs.indexOf(nan));
console.log(vs.includes(new V(NaN, 'n', ref)), vs.indexOf(new V(NaN, 'n', ref)));
const ns = [new Nested(nan, a)];
console.log(ns.includes(new Nested(nan, b)), ns.indexOf(new Nested(nan, b)));
ref.n = 8;
console.log(a === b, a.sum());


// The legacy JSDoc tag is inert on mutable, derived classes with recursive fields.
class Base {}
/** @value */
class Link extends Base {
  next: Link | undefined = undefined;
}
const link = new Link();
link.next = link;
const erased: unknown = link;
console.log(link.next === erased, new Link() === link);

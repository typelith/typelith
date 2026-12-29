// Typed homogeneous `this` (receivers.ts, calls.ts, flow.ts).
class Counter {
  n = 0;
  bump(): number { return ++this.n; }
  static zero(): number { return 0; }
  static make(): Counter { return new this(); }
}
const c = new Counter();
// @expect TSS1019
function plain(): unknown { return this; }
function withThis(this: Counter): number { return this.n; } // (a): a declared `this: T`
function nullable(this: Counter | null): boolean { return this === null; }
const nil: [null] = [null];
nullable.call(null);
nullable.call(...nil);
// @expect TSS1019
c.bump["call"]({ n: 1, bump() { return 1; } });
// @expect TSS1019
c.bump.call(...nil);
const unbound = c.bump; // a method value: `(this: Counter) => number`
// @expect TSS1057
unbound();
const zero = [1].map(Counter.zero); // a static method without `this` is a plain function
// @expect TSS1057
const maker = [1].map(Counter.make);
const sameSource = c.bump.bind(c); // the method's own receiver
const other = c.bump.call(new Counter()); // (c): the same type
const viaValue = unbound.call(c) + withThis.call(c);
const f = (x: number): number => x + 1;
console.log(f.call(undefined, 1), f.apply(null, [2]));
// Receiver-free functions ignore thisArg.
console.log(f.call(c, 1));
[1, 2].forEach((x) => console.log(x), c);
// @expect TSS1057
const h: { bump: () => number } = c;
const lit = { n: 1, get(): number { return this.n; } };
// @expect TSS1057
const copy = { ...lit };
function maybeLiteral(x: typeof lit | null, y: typeof lit | undefined): void {
  // @expect TSS1019
  lit.get.call(x);
  // @expect TSS1019
  lit.get["apply"](y, []);
}
// @expect TSS1019
const borrowed = c.bump.call(lit);
console.log(plain, withThis, unbound, zero, maker, sameSource, other, viaValue, h, copy, borrowed, c.bump === new Counter().bump);
// Both arms of `?:` / `||` / `&&` / `??` carry their receiver constraints.
class Left { l = 1; m(): number { return this.l; } k(): number { return this.l + 1; } }
class Right { r = "r"; m(): number { return this.r.length; } }
const flag = Math.random() > 0.5;
const left = new Left();
const right = new Right();
// @expect TSS1019
const mixed = (flag ? left.m : right.m).call(left); // a Left would reach Right.m
const same = (flag ? left.m : left.k).call(left); // both arms take a Left
function free(this: unknown): number { return 1; }
const either = flag ? free : c.bump;
// @expect TSS1057
either(); // the right arm needs a Counter
const eitherBound = either.call(c); // a Counter fits both arms
const maybe: ((this: unknown) => number) | undefined = flag ? free : undefined;
// @expect TSS1057
(maybe ?? c.bump)();
const lit2 = { n: 2, s: "s", get(): number { return this.n; } };
// @expect TSS1019
const twoLiterals = (flag ? lit.get : lit2.get).call(lit); // two literal classes: no object is both
console.log(mixed, same, eitherBound, twoLiterals);
// A value flowing into a typed position is checked on every arm, the right one too; a method of an object
// literal that uses `this` takes only that literal's objects, also through a function type or a variable.
class Base { b = 1; m(): number { return this.b; } }
class Sub extends Base { s = 2; override m(): number { return this.s; } }
const base = new Base();
const sub = new Sub();
// @expect TSS1057
const toBase: (this: Base) => number = flag ? base.m : sub.m; // a Base would reach Sub.m
const toSub: (this: Sub) => number = flag ? base.m : sub.m; // a Sub fits both arms
// @expect TSS1057
const litSink: (this: { n: number; get(): number }) => number = lit.get; // any such object, not only lit's
const twin = { n: 3, get(): number { return this.n; } };
let held = lit.get;
// @expect TSS1057
held = twin.get; // held's receivers are lit's objects
let leftM = left.m;
leftM = left.k; // both take a Left
// @expect TSS1057
leftM = right.m; // a Left would reach Right.m
let plainFn: () => number = f.bind(undefined, 1);
// @expect TSS1057
plainFn = c.bump; // the variable's type has no 'this'
console.log(toBase, toSub, litSink, held, leftM, plainFn);

// An explicit generic receiver keeps its identity, including contextual method slots.
function genericReceiver<This extends object>(value: This): (this: This) => number {
  const slots: ClassAccessorDecoratorResult<This, number> = {
    get: function(this: This): number { return 1; },
    set: function(this: This, _value: number): void {},
    init: function(this: This, value: number): number { return value; },
  };
  const get = function(this: This): number { return 1; };
  get.call(value);
  return get;
}
// @expect TSS1057
const mismatchedSlot: { get(this: { a: number }): number } = { get: function(this: { b: number }): number { return this.b; } };

// `super.x = v` (calls.ts superAssign): a base setter runs on the receiver; over a method, a static field or
// a static method JS defines an own property on the receiver (OrdinarySet, Receiver = this)
// (tests/trace/own/class-super-set-receiver).
class SuperBase {
  static sf: number = 2;
  static set option(v: number) {}
  set s(v: number) {}
  get other(): number { return 0; }
  set other(v: number) {}
  get s(): number { return 0; }
  m(): number { return 4; }
  static sm(): number { return 5; }
}
class SuperLeaf extends SuperBase {
  writes(): void {
    super.s = 1;
    super.m = (): number => 6;
    super["s"] = 7;
  }
  dynamic(k: "s" | "other"): void {
    super[k] = 8;
    // a compound assignment needs a statically resolved super read.
    // @expect TSS1064
    super[k] += 1;
  }
  static statics(): void {
    super.sf = 8;
    super.sm = (): number => 9;
  }
}
function mixedStatic(k: "sf" | "option"): void {
  // a computed constructor store must distinguish static data from setters.
  // @expect TSS1064
  SuperLeaf[k] = 9;
}
console.log(new SuperLeaf().writes(), SuperLeaf.statics());

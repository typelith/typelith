// `new` on a value that holds one of several classes makes an instance of the class that the value is.
class P { x = 1; name(): string { return "P"; } }
class Q { x = 2; name(): string { return "Q"; } }
class R extends P { override name(): string { return "R"; } }
type Exact<X, Y> = (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;

function pick(range: boolean): string {
  const E = range ? RangeError : SyntaxError;
  const e = new E("x");
  return `${e.name} ${e instanceof RangeError} ${e instanceof SyntaxError}`;
}
console.log(pick(true), pick(false));

function make(c: boolean) {
  const C = c ? P : Q;
  const both: Exact<typeof C, typeof P | typeof Q> = true;
  return new C();
}
console.log(make(true).name(), make(true).x, make(false).name(), make(false).x);

// A subclass is still one of its base.
function derived(c: boolean) {
  const C = c ? P : R;
  const base: Exact<typeof C, typeof P> = true;
  return new C();
}
console.log(derived(true).name(), derived(false).name());

const kinds = [TypeError, RangeError, EvalError];
console.log(kinds.map((K) => new K("m").name).join());

function error(k: number) {
  if (k === 0) return new RangeError("r");
  if (k === 1) return new SyntaxError("s");
  return new Error("e");
}
for (let k = 0; k < 3; k++) console.log(error(k).name, error(k).message);
function thrown(c: boolean) { return c ? new RangeError("r") : new URIError("u"); }
console.log(thrown(true).name, thrown(false).name, thrown(false) instanceof URIError);

// Subclasses that add nothing to their base, also inside another type.
class Left extends P {}
class Right extends P {}
function inside(k: number) {
  const o = k === 0 ? { of: new P() } : k === 1 ? { of: new Left() } : { of: new Right() };
  const base: Exact<typeof o, { of: P }> = true;
  return o.of;
}
for (let k = 0; k < 3; k++) console.log(inside(k) instanceof Left, inside(k) instanceof Right, inside(k).name());
function siblings(c: boolean) { return c ? [new Left()] : [new Right()]; }
const apart: Exact<ReturnType<typeof siblings>, Left[] | Right[]> = true;
console.log(siblings(true)[0] instanceof Left, siblings(false)[0] instanceof Right, siblings(false)[0]?.x);
function classes(k: number) {
  const C = k === 0 ? Left : Right;
  const both: Exact<typeof C, typeof Left | typeof Right> = true;
  return new C() instanceof Right;
}
console.log(classes(0), classes(1));

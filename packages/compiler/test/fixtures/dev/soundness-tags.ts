// Type lies that use non-array / non-function / other-class heap values as arrays, functions and class instances (soundness.md §1 R1):
// unboxing and convert.check must check array storage / function / preorder range tags and throw a catchable TypeError at the first
// mismatch with the declared type, never read length of an ObjectHeader / StringHeader as an array header (heap out-of-bounds read). Node keeps going with JS semantics there, so this sample's
// expected output is in soundness-tags.dev.expected (every probe throws TypeError).
function probe(name: string, f: () => void): void {
  try {
    f();
    console.log(name, "ok");
  } catch (e) {
    console.log(name, "threw", "" + e);
  }
}
class P {
  x = 1;
}
probe("obj-as-array-set", () => {
  ({} as unknown as number[])[0] = 1;
});
probe("obj-as-array-get", () => {
  const a = {} as unknown as number[];
  console.log(a[0]);
});
probe("str-as-array", () => {
  const u: unknown = "hello, world, this is a long string";
  const a = u as string[];
  console.log(a.length);
});
probe("str-as-func", () => {
  ("hello" as unknown as () => void)();
});
probe("obj-as-func", () => {
  const u: unknown = { a: 1 };
  const f = u as (x: number) => number;
  console.log(f(1));
});
probe("closure-param-array", () => {
  const len = (xs: number[]): number => xs.length;
  const g = len as unknown as (x: unknown) => number;
  console.log(g({}));
});
probe("closure-param-func", () => {
  const call = (h: () => number): number => h();
  const g = call as unknown as (x: unknown) => number;
  console.log(g("not a function"));
});
probe("closure-param-class", () => {
  const getX = (p: P): number => p.x;
  const g = getX as unknown as (x: unknown) => number;
  console.log(g({}));
});
class Holder {
  first(xs: number[]): number {
    return xs.length;
  }
}
interface Loose {
  first(xs: unknown): number;
}
probe("method-param-array", () => {
  const h = new Holder() as unknown as Loose;
  console.log(h.first({}));
});
const good = [1, 2, 3];
const asUnknown: unknown = good;
const back = asUnknown as number[];
back[3] = 4;
const fnU: unknown = (x: number): number => x + 1;
console.log(back.length, back[3], (fnU as (x: number) => number)(41));

// A class is printed as one, with the class it extends and its static members; a function with the name of its constructor.
class A {}
class B extends A {
  static z = 3;
  static m(): void {}
}
class C {
  static nested = { q: { r: { t: 1 } } };
  static list = [B, A];
}
const Unnamed = class {};
class M extends Map<string, number> {}
class E extends TypeError {}
console.log(A, B, [B], C);
console.log({ a: { b: { c: B, d: A } } }, Unnamed, [class {}, class extends A {}], M, E);
console.log(Map, Date);
const arrow = (): void => {};
async function wait(): Promise<void> {}
function* count(): Generator<number> { yield 1; }
async function* later(): AsyncGenerator<number> { yield 1; }
const lazy = async (): Promise<void> => {};
console.log(arrow, wait, count, later, lazy, [async (): Promise<void> => {}, function* (): Generator<number> {}], arrow.bind(null));
console.log("%s %o", "text", 1, B);

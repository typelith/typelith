// Literal-class members that do not use `this` are closure fields, called with method syntax.
interface Box { n: number; get(): number; add(k: number): number; }
function mk(): Box {
  return { n: 2, get(): number { return this.n; }, add(k: number): number { return k + 1; } };
}
const b = mk();
console.log(b.get(), b.add(4));
const lit = { n: 3, get(): number { return this.n; }, plain(k: number): number { return k * 3; } };
console.log(lit.get(), lit.plain(2));
class Holder {
  run: (k: number) => number;
  base = 10;
  constructor(f: (k: number) => number) {
    this.run = f;
  }
}
const h = new Holder((k: number): number => k + 1);
console.log(h.run(4), h.base);
const tools = { twice: (k: number): number => k * 2 };
console.log(tools.twice(8));

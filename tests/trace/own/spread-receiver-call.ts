// TSS1019: a spread argument does not exempt `.call` / `.bind` from the receiver rule. `bump` is
// Counter's method; Lookalike has the same shape but is another class, so borrowing `bump` for it is rejected whether
// the receiver is written before a spread tail or comes out of a tuple spread. V8 runs it (prints 102 / 105).
class Counter {
  n = 1;
  bump(by: number): number {
    this.n += by;
    return this.n;
  }
}
class Lookalike {
  n = 100;
  bump(by: number): number {
    this.n += by;
    return this.n;
  }
}
const c = new Counter();
const other = new Lookalike();
const by: [number] = [2];
console.log(c.bump.call(other, ...by));
const args: [Lookalike, number] = [other, 3];
console.log(c.bump.call(...args));

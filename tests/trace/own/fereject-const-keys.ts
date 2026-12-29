// Front-end shapes that used to be rejected: inferred bigint literal types and
// `super[Symbol.iterator]` / `super["m"]` with a constant key.

class Bag {
  items: number[] = [];
  constructor(xs: number[]) { this.items = xs; }
  *[Symbol.iterator](): Generator<number, void, unknown> { for (const x of this.items) yield x; }
  label(): string { return "bag"; }
}
class Doubled extends Bag {
  override *[Symbol.iterator](): Generator<number, void, unknown> {
    for (const x of super[Symbol.iterator]()) yield x * 2;
  }
  override label(): string { return "doubled " + super["label"](); }
}
const d = new Doubled([1, 2, 3]);
console.log([...d].join(","), d.label());

const small = 5n;
const big = 18446744073709551616n;
const pair = [7n, -7n];
const lit: 5n = 5n;
function pick(c: boolean): number | bigint { return c ? 3n : 4; }
console.log(small + big, pair[0]! * pair[1]!, lit === small, pick(true), pick(false), typeof big);

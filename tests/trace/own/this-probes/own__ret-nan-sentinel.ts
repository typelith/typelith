// The dynamic-`this` probes split out of ret-nan-sentinel.ts (a method taken as a value and called with `.call`, a bound method);
class Shape {
  readonly k: number;
  constructor(k: number) {
    this.k = k;
  }
  area(): number | null {
    return this.k > 0 ? this.k * this.k : null;
  }
  static pick(k: number): number | undefined {
    return k > 1 ? k : undefined;
  }
  get half(): number | null {
    return this.k === 0 ? null : this.k / 2;
  }
}
class Round extends Shape {
  override area(): number | null {
    return this.k > 1 ? 3 * this.k * this.k : null;
  }
}
const one = new Round(5);
const m = one.area;
const bound = one.area.bind(new Round(0));
console.log("method value", m.call(new Round(2)), bound(), [1, 2, 3].map((k) => Shape.pick(k)).join("/"));
export {};

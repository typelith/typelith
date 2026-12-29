const counter = {
  n: 0,
  inc(by: number): number {
    this.n += by;
    return this.n;
  },
  label(): string {
    return "counter";
  },
};
counter.inc(2);
const label = counter.label;
console.log(counter.inc(3), label(), counter.label());

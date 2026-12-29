// Classes holding object-literal-typed fields and returning shapes.
type Stats = { count: number; sum: number; min: number; max: number };
class Accumulator {
  private stats: Stats = { count: 0, sum: 0, min: Infinity, max: -Infinity };
  add(x: number): Accumulator {
    this.stats.count++;
    this.stats.sum += x;
    if (x < this.stats.min) this.stats.min = x;
    if (x > this.stats.max) this.stats.max = x;
    return this;
  }
  snapshot(): Stats {
    return { count: this.stats.count, sum: this.stats.sum, min: this.stats.min, max: this.stats.max };
  }
  mean(): number {
    return this.stats.count === 0 ? NaN : this.stats.sum / this.stats.count;
  }
}
const acc = new Accumulator();
console.log(acc.mean(), acc.snapshot().min);
acc.add(4).add(-2).add(10);
const s = acc.snapshot();
console.log(s.count, s.sum, s.min, s.max, acc.mean().toFixed(3));
acc.add(100);
console.log(s.count, acc.snapshot().count);

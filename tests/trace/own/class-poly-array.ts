// Polymorphic arrays, method calls through interfaces implemented by classes.
interface Visitor {
  visit(n: number): void;
  result(): string;
}
class SumV implements Visitor {
  private s = 0;
  visit(n: number): void {
    this.s += n;
  }
  result(): string {
    return `sum=${this.s}`;
  }
}
class MaxV implements Visitor {
  private m = -Infinity;
  visit(n: number): void {
    if (n > this.m) this.m = n;
  }
  result(): string {
    return `max=${this.m}`;
  }
}
class CountV {
  private c = 0;
  visit(n: number): void {
    if (n > 0) this.c++;
  }
  result(): string {
    return `positive=${this.c}`;
  }
}
const vs: Visitor[] = [new SumV(), new MaxV(), new CountV()];
const data = [3, -1, 4, -1, 5, -9, 2, 6];
for (const d of data) for (const v of vs) v.visit(d);
console.log(vs.map((v) => v.result()).join("; "));

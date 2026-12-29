// Static fields and methods.
class Counter {
  static count = 0;
  static readonly LIMIT = 3;
  id: number;
  constructor() {
    Counter.count++;
    this.id = Counter.count;
  }
  static reset(): void {
    Counter.count = 0;
  }
  static make(n: number): Counter[] {
    const out: Counter[] = [];
    for (let i = 0; i < n; i++) out.push(new Counter());
    return out;
  }
}
console.log(Counter.count, Counter.LIMIT);
const cs = Counter.make(3);
console.log(Counter.count, cs.map((c) => c.id).join(","));
Counter.reset();
console.log(Counter.count, new Counter().id);
class MathUtil {
  static square(x: number): number {
    return x * x;
  }
  static sumSquares(xs: number[]): number {
    let s = 0;
    for (const x of xs) s += MathUtil.square(x);
    return s;
  }
}
console.log(MathUtil.square(7), MathUtil.sumSquares([1, 2, 3]));
class Sub extends Counter {
  static label = "sub";
}
console.log(Sub.label, new Sub().id, Counter.count);

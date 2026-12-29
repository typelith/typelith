interface Step {
  done: boolean;
  value: number;
}
interface Cursor {
  next(): Step;
}
class Range {
  constructor(private lo: number, private hi: number) {}
  [Symbol.iterator](): Cursor {
    let i = this.lo;
    const hi = this.hi;
    return { next: (): Step => (i < hi ? { value: i++, done: false } : { value: 0, done: true }) };
  }
}
let sum = 0;
for (const x of new Range(1, 4)) sum += x;
const it = new Range(0, 2)[Symbol.iterator]();
const lit = {
  [Symbol.iterator](): Cursor {
    return new Range(5, 6)[Symbol.iterator]();
  },
};
console.log(sum, it.next().value, lit[Symbol.iterator]().next().value);

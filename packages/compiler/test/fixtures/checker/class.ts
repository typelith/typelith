class Counter {
  count: number = 0;
  step: number;
  constructor(step: number) {
    this.step = step;
  }
  tick(): number {
    this.count += this.step;
    return this.count;
  }
}
const c = new Counter(2);
c.tick();
console.log(c.tick());

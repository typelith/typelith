// Methods in object literals using `this`.
interface Counter {
  n: number;
  step: number;
  inc(): number;
  reset(): void;
}
const c: Counter = {
  n: 0,
  step: 2,
  inc() {
    this.n += this.step;
    return this.n;
  },
  reset() {
    this.n = 0;
  },
};
c.inc();
c.inc();
console.log(c.inc(), c.n);
c.reset();
c.step = 5;
console.log(c.inc());
const calc = {
  acc: 1,
  mul(k: number) {
    this.acc *= k;
    return this.acc;
  },
};
console.log(calc.mul(3), calc.mul(4), calc.acc);

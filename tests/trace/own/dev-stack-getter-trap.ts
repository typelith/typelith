// @deviation: #6 — Unbounded recursion through getters and constructors traps ("call stack exhausted"); #362 covers
// accessor and constructor calls like ordinary ones
class Chain {
  constructor(readonly n: number) {}
  get total(): number {
    return this.n === 0 ? 0 : this.n + new Chain(this.n - 1).total;
  }
}
class Grow {
  readonly child: Grow | null;
  constructor(n: number) {
    this.child = n === 0 ? null : new Grow(n - 1);
  }
}
console.log("shallow", new Chain(10).total, new Grow(3).child !== null);
console.log("before");
try {
  console.log(new Chain(100000000).total);
} catch (e) {
  // JS: caught true
  console.log("caught", e instanceof RangeError);
}
// JS: after
console.log("after", new Grow(100000000).child !== null);

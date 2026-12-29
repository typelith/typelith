// A method used only by a coroutine must retain its boxed entry for cached MIR.
class V {
  constructor(readonly x: number) {}
  m(n: number): V { return new V(this.x + n); }
  *values(): Generator<number> { yield this.x; yield this.m(2).x; }
}
class E { v = new V(0); }
function* gf(e: E): Generator<number> {
  yield e.v.x;
  e.v = e.v.m(1);
  yield e.v.x;
}
function* local(v: V): Generator<number> {
  yield v.x;
  v = v.m(3);
  yield v.x;
}
console.log([...gf(new E())].join());
console.log([...local(new V(4))].join());
console.log([...new V(5).values()].join());

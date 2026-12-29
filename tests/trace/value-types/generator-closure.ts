class V {
  constructor(readonly x: number) {}
  m(n: number): V { return new V(this.x + n); }
}
function* gf(v: V): Generator<number> {
  const bump = (n: number): V => v.m(n);
  yield bump(1).x;
  v = bump(2);
  yield (() => bump(3))().x;
  const next = (): V => bump(4);
  yield next().x;
}
function capture(v: V): () => Generator<number> {
  return function* (): Generator<number> {
    yield v.m(5).x;
    yield v.m(6).x;
  };
}
console.log([...gf(new V(10))].join());
console.log([...capture(new V(20))()].join());

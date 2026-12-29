class V {
  constructor(readonly x: number) {}
  m(n: number): V { return new V(this.x + n); }
}
class E { v = new V(0); }
function* gf(e: E): Generator<number, number | void> {
  try {
    e.v = e.v.m(1);
    yield e.v.x;
    throw new Error('stop');
  } catch {
    e.v = e.v.m(2);
    yield e.v.x;
  } finally {
    e.v = e.v.m(4);
    yield e.v.x;
  }
}
const e = new E();
console.log([...gf(e)].join(), e.v.x);
const early = new E();
const g = gf(early);
console.log(g.next().value);
console.log(g.return(9).value, early.v.x);
console.log(g.next().value, early.v.x);
async function af(v: V): Promise<number> {
  try { await null; return v.m(8).x; }
  finally { await null; console.log(v.m(16).x); }
}
async function main(): Promise<void> { console.log(await af(new V(1))); }
void main();

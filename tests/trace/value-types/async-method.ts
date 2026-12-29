class V {
  constructor(readonly x: number) {}
  m(n: number): V { return new V(this.x + n); }
}
class E { v = new V(0); }
async function af(e: E): Promise<number> {
  const old = e.v;
  await null;
  e.v = old.m(1);
  return e.v.x;
}
async function local(v: V): Promise<number> {
  await Promise.resolve(0);
  return v.m(2).x;
}
function capture(v: V): () => Promise<V> {
  return async (): Promise<V> => { await null; return v.m(3); };
}
async function main(): Promise<void> {
  console.log(await af(new E()), await local(new V(4)));
  console.log((await capture(new V(5))()).x);
}
void main();

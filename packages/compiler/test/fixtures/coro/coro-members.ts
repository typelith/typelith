// method coroutines (this in the frame), async arrow functions capturing the environment, generator methods
class Counter {
  n = 0;
  async add(k: number): Promise<number> {
    await null;
    this.n += k;
    return this.n;
  }
  *items(): Generator<number, void, unknown> {
    for (let i = 0; i < this.n; i++) yield i * 10;
  }
}

const base = 100;
function maker(d: number): (x: number) => Promise<number> {
  let calls = 0;
  return async (x: number): Promise<number> => {
    calls++;
    const v = await x;
    return v + d + base + calls;
  };
}

const c = new Counter();
c.add(2).then((v) => {
  console.log("add", v);
  for (const x of c.items()) console.log("item", x);
});
c.add(1).then((v) => console.log("add", v));
const f = maker(5);
f(1).then((v) => console.log("f", v));
f(2).then((v) => console.log("f", v));

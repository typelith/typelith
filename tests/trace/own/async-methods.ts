// async methods use `this` across awaits; arrows inside keep the method's this.
class Counter {
  n = 0;
  constructor(readonly name: string) {}
  async add(k: number): Promise<number> {
    await null;
    this.n += k;
    const again = async (): Promise<void> => {
      await null;
      this.n *= 2;
    };
    await again();
    return this.n;
  }
  static async make(name: string): Promise<Counter> {
    await null;
    return new Counter(name);
  }
}
class Loud extends Counter {
  override async add(k: number): Promise<number> {
    const r = await super.add(k);
    console.log(`${this.name} added ${k} -> ${r}`);
    return r;
  }
}
const obj = {
  base: 5,
  async scaled(x: number): Promise<number> {
    await null;
    return this.base * x;
  },
};
async function main(): Promise<void> {
  const c = await Counter.make("c");
  console.log(await c.add(3), c.n);
  const l = new Loud("loud");
  await l.add(1);
  await l.add(2);
  console.log(await obj.scaled(4));
}
main();

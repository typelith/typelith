// await inside object / array literals and call arguments.
async function num(n: number): Promise<number> {
  await null;
  return n;
}
function describe(a: number, b: string, c: number): string {
  return `${a}/${b}/${c}`;
}
async function main(): Promise<void> {
  const o = { a: await num(1), b: "two", c: await num(3) };
  console.log(o.a + o.c, o.b);
  const nested = { inner: { v: await num(4) }, list: [await num(5), 6] };
  console.log(nested.inner.v, nested.list.join("+"));
  console.log(describe(await num(7), "x", await num(8)));
  const xs = [1, 2];
  xs.push(await num(3));
  console.log(xs.join(","));
  const m = new Map<string, number>();
  m.set("k", await num(9));
  console.log(m.get("k"));
  console.log(String(await num(10)).padStart(4, "0"));
}
main();

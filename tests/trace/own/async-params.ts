// Default, optional, rest and destructured parameters of async functions.
async function withDefaults(a: number, b: number = a * 2, c?: string): Promise<string> {
  await null;
  return `${a} ${b} ${c ?? "no c"}`;
}
async function withRest(head: string, ...rest: number[]): Promise<number> {
  let s = 0;
  for (const r of rest) s += await Promise.resolve(r);
  return head.length + s;
}
async function destructured({ x, y }: { x: number; y: number }, [p, q]: number[]): Promise<number> {
  await null;
  return x * y + (p ?? 0) - (q ?? 0);
}
async function mutatesParam(n: number): Promise<number> {
  while (n > 1) {
    n = await Promise.resolve(n % 2 === 0 ? n / 2 : 3 * n + 1);
  }
  return n;
}
async function capturedParam(n: number): Promise<number> {
  const get = (): number => n;
  await null;
  n += 5;
  await null;
  return get();
}
async function main(): Promise<void> {
  console.log(await withDefaults(1));
  console.log(await withDefaults(1, 5, "c"));
  console.log(await withRest("abc", 1, 2, 3));
  console.log(await destructured({ x: 3, y: 4 }, [10, 2]));
  console.log(await mutatesParam(27));
  console.log(await capturedParam(1));
}
main();

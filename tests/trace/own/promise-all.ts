// Promise.all: result order follows input order, values may be non-promises, first rejection wins.
function delay<T>(ms: number, v: T): Promise<T> {
  return new Promise<T>((resolve) => setTimeout(() => resolve(v), ms));
}
async function main(): Promise<void> {
  const r = await Promise.all([delay(20, "slow"), delay(5, "fast"), 42, Promise.resolve(true)]);
  console.log(r.length, r[0], r[1], r[2], r[3]);
  const empty = await Promise.all([]);
  console.log("empty", empty.length);
  try {
    await Promise.all([delay(10, 1), Promise.reject(new Error("bad")), delay(1, 2)]);
  } catch (e) {
    console.log("rejected:", (e as Error).message);
  }
  const [a, b] = await Promise.all([Promise.resolve(1), Promise.resolve("two")]);
  console.log(a + 1, b.toUpperCase());
  const settled: [PromiseSettledResult<number>] = await Promise.allSettled([Promise.resolve(8)]);
  console.log(JSON.stringify(settled));
}
main();

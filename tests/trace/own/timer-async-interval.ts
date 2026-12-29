// An interval driving an async consumer through a queue of promises.
async function main(): Promise<void> {
  const values: number[] = [];
  const waiters: ((v: number) => void)[] = [];
  let produced = 0;
  const id = setInterval(() => {
    produced++;
    const w = waiters.shift();
    if (w) w(produced);
    else values.push(produced);
    if (produced === 5) clearInterval(id);
  }, 3);
  const next = (): Promise<number> => {
    const v = values.shift();
    if (v !== undefined) return Promise.resolve(v);
    return new Promise((resolve) => waiters.push(resolve));
  };
  let sum = 0;
  for (let i = 0; i < 5; i++) sum += await next();
  console.log("sum", sum);
}
main();

// Tick counts of await: native promise (1), plain value (1), thenable (2), and an async
// function returning a promise (3) vs returning a value (1) — must match Node exactly.
const events: string[] = [];
let tick = 0;
function counter(n: number): void {
  if (n === 0) return;
  Promise.resolve().then(() => {
    tick++;
    counter(n - 1);
  });
}
async function retValue(): Promise<number> {
  return 1;
}
async function retPromise(): Promise<number> {
  return Promise.resolve(1);
}
async function awaitThenReturn(): Promise<number> {
  return await Promise.resolve(1);
}
async function probe(name: string, f: () => Promise<unknown>): Promise<void> {
  await f();
  events.push(`${name} done at tick ${tick}`);
}
counter(12);
probe("await promise", () => Promise.resolve(1));
probe("await value", async () => 5);
probe("async returns value", retValue);
probe("async returns promise", retPromise);
probe("async returns awaited", awaitThenReturn);
(async () => {
  await 7;
  events.push(`await 7 at tick ${tick}`);
  await { then: (r: (v: number) => void) => r(1) };
  events.push(`await thenable at tick ${tick}`);
})();
setTimeout(() => console.log(events.join("\n")), 0);

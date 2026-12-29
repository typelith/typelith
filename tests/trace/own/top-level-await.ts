// Top-level await in the entry module.
function delay(v: number): Promise<number> {
  return new Promise((resolve) => setTimeout(() => resolve(v), 1));
}
console.log("start");
const a = await delay(1);
let total = a;
for (let i = 0; i < 3; i++) {
  total += await delay(i);
}
console.log("total", total);
const fns: (() => number)[] = [];
for (const k of [10, 20]) {
  const x = await Promise.resolve(k);
  fns.push(() => x + total);
}
console.log(fns.map((f) => f()).join(","));
class Late {
  static v = a + 100;
  get(): number { return Late.v + total; }
}
console.log(new Late().get());
async function* gen(): AsyncGenerator<number> { yield 1; yield 2; }
for await (const g of gen()) console.log("gen", g);
try {
  await Promise.reject(new Error("boom"));
} catch (e) {
  console.log("caught", (e as Error).message);
}
setTimeout(() => console.log("timer sees", total), 0);
queueMicrotask(() => console.log("microtask"));
console.log("end of module");
export {};

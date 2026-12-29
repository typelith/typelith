const show = async (name: string, f: () => Promise<unknown>): Promise<void> => {
  try { console.log(name, await f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : e instanceof Error ? e.message : "?"); }
};
async function* gen(n: number, end: string): AsyncGenerator<number> {
  try { for (let i = 0; i < n; i++) { await null; yield i; } } finally { console.log("end", end); }
}
const later = <T>(v: T, ms: number): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(v), ms));

const all: number[] = await Array.fromAsync(gen(3, "all"));
console.log(all, all.length);
await show("mapped", () => Array.fromAsync(gen(3, "mapped"), (x, i) => `${x}:${i}`));
await show("async mapper", () => Array.fromAsync(gen(3, "async mapper"), async (x) => x * 2));
await show("promises", () => Array.fromAsync([later("a", 5), "b", later("c", 1)]));
await show("set", () => Array.fromAsync(new Set([1, Promise.resolve(2)])));
await show("string", () => Array.fromAsync("héy"));
await show("array-like", () => Array.fromAsync({ length: 3, 0: "x", 1: later("y", 1) }));
await show("empty", () => Array.fromAsync([]));
await show("stream", () => Array.fromAsync(new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); c.close(); } })));

// an error closes the iterator and rejects
await show("mapper throws", () => Array.fromAsync(gen(3, "mapper throws"), (x) => { if (x === 1) throw new Error("no " + x); return x; }));
await show("mapper rejects", () => Array.fromAsync(gen(3, "mapper rejects"), (x) => Promise.reject(new Error("r" + x))));
await show("item rejects", () => Array.fromAsync([Promise.resolve(1), Promise.reject(new Error("item"))]));
await show("null", () => Array.fromAsync(null as unknown as number[]));

// it returns a promise at once, and takes the values one at a time
const order: string[] = [];
const p = Array.fromAsync([1, 2], async (x) => { order.push("in" + x); await later(0, 1); order.push("out" + x); return x; });
order.push("sync");
await p;
console.log(order.join());

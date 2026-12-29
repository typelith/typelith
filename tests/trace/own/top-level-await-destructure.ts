// When the entry module has top-level await, destructuring declarations at module top level (the whole module body goes into an async function):
// the destructuring write is the initialization of the binding and must not be TDZ-checked as "access before initialization"; reads before await while really uninitialized still throw ReferenceError.
function delay<T>(v: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(v), 1));
}

function readLate(): number {
  return late;
}
function readLateArr(): string {
  return lateArr;
}
function tryRead(tag: string, f: () => unknown): void {
  try {
    console.log(tag, f());
  } catch (e) {
    console.log(tag, e instanceof ReferenceError ? "ReferenceError" : "other");
  }
}

// counterexample: in the synchronous part, a read through a function before the destructuring declaration
tryRead("before-await late", readLate);
const early = () => lateArr;
tryRead("before-await lateArr", early);

const src = { a: 1, b: "two", inner: { c: [3, 4] as [number, number] }, opt: undefined as number | undefined };
const { a, b } = src;
let { inner: { c: [c0, c1] }, opt = 42 } = src;
const [x, , y = "y-default", ...rest] = ["x", "skip", undefined, "r1", "r2"] as (string | undefined)[];
let [p = 10, [q = 0] = [20]] = [] as [number?, number[]?];
console.log("sync", a, b, c0, c1, opt, x, y, rest.join("+"), p, q);

const readAll = (): string => [a, b, c0, c1, opt, x, y, p, q].join(",");
console.log("closure before await", readAll());

await Promise.resolve();
console.log("after first await", a, b, c0, opt, p, q);
opt = opt + 1;
c0 = c0 * 10;
[p, q] = [q, p];
console.log("written", readAll());

// counterexample: after one await, reads before the destructuring declaration still throw
tryRead("after-await late", readLate);
tryRead("after-await lateArr", readLateArr);

const { late, more = await delay(7) } = { late: await delay(5) } as { late: number; more?: number };
const lateSrc: [string, { d?: string }?] = [await delay("arr")];
let [lateArr, { d = "d-default" } = {}] = lateSrc;
console.log("late", late, more, lateArr, d, readLate(), readLateArr(), early());

await delay(0);
lateArr = lateArr + "!";
d = d.toUpperCase();
console.log("final", readAll(), late, more, readLateArr(), d);
setTimeout(() => console.log("timer", readAll(), readLate(), early(), d), 0);

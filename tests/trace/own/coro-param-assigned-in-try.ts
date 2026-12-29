// A parameter assigned inside try / catch / finally keeps its new value over the suspensions that follow: the step function
// copies the arguments into the frame once, not on every resume.
const later = async (v: string): Promise<string> => { await null; return v; };
const pause = async (): Promise<void> => { await null; };
const fail = async (): Promise<string> => { await null; throw new Error("no"); };
const out = (name: string, ...v: unknown[]): void => console.log(name + ": " + v.map(String).join(" "));

async function twoTrys(next?: Promise<string>): Promise<void> {
  for (let i = 0; i < 3; i++) {
    let p: string;
    try { p = await (next ?? later("read " + i)); next = undefined; }
    catch { return; }
    try { await pause(); out("two trys", p); }
    catch { return; }
  }
}
async function noLoop(p: string): Promise<void> {
  try { p = "new"; } catch { return; }
  await pause();
  out("no loop", p);
}
async function awaitInside(p: string): Promise<void> {
  try { p = await later("new"); } catch { return; }
  await pause();
  out("await inside", p);
}
async function inCatch(p: string): Promise<void> {
  try { p = await fail(); }
  catch { p += " caught"; }
  finally { await pause(); }
  await pause();
  out("catch", p);
}
async function inFinally(p: string): Promise<void> {
  try {
    try { await pause(); } finally { p += " finally"; await pause(); }
  } catch { return; }
  await pause();
  out("finally", p);
}
async function nested(a: number, b: number): Promise<void> {
  try {
    a++;
    await pause();
    try { b += a; await pause(); a += b; await fail(); }
    catch { b *= 2; await pause(); a *= 2; }
    await pause();
  } finally { a++; await pause(); }
  await pause();
  out("nested", a, b);
}
async function seenByCatch(p: string): Promise<void> {
  try { p = "new"; await pause(); await fail(); }
  catch { out("seen by catch", p); }
}
async function* numbers(): AsyncGenerator<number> { yield 1; await pause(); yield 2; yield 3; }
async function forAwait(sum: number, last: string): Promise<void> {
  for await (const n of numbers()) {
    try { sum += n; last = "n" + n; await pause(); } catch { return; }
    await pause();
  }
  out("for await", sum, last);
}
function* gen(n: number, [s] = ["a"]): Generator<string> {
  for (let i = 0; i < 3; i++) {
    try { n++; s += n; yield "in " + n; } finally { n *= 2; }
    yield "after " + n + " " + s;
  }
}
async function* asyncGen(n: number, s = "a"): AsyncGenerator<string> {
  try { n++; s += n; yield s; n++; } finally { s += "!"; }
  yield s + n;
  await pause();
  yield s + n;
}
async function defaults(a: string, b = a + "b", { c } = { c: "c" }, ...rest: number[]): Promise<void> {
  try { a += "1"; b += "2"; c += "3"; rest = [...rest, 4]; await pause(); } catch { return; }
  await pause();
  out("defaults", a, b, c, rest.join(","));
}
async function captured(p: string): Promise<void> {
  const read = (): string => p;
  try { p = "new"; await pause(); } catch { return; }
  await pause();
  out("captured", p, read());
}
class Counter {
  start: number;
  constructor(start: number) { this.start = start; }
  async run(by: number): Promise<number> {
    try { by += this.start; await pause(); } catch { return -1; }
    await pause();
    return by;
  }
}
const arrow = async (n: number | null): Promise<void> => {
  while (n !== null) {
    try { n = n > 2 ? null : n + 1; } catch { return; }
    await pause();
    out("arrow", n);
  }
};
// not a parameter: was right before
async function local(): Promise<void> {
  let p: string | undefined = "first";
  for (let i = 0; i < 2; i++) {
    try { await pause(); out("local", p); p = undefined; } catch { return; }
    try { await pause(); } catch { return; }
  }
}

await twoTrys(later("next"));
await noLoop("old");
await awaitInside("old");
await inCatch("old");
await inFinally("old");
await nested(1, 10);
await seenByCatch("old");
await forAwait(10, "none");
out("generator", [...gen(1)].join(", "));
const parts: string[] = [];
for await (const s of asyncGen(1)) parts.push(s);
out("async generator", parts.join(", "));
await defaults("a", undefined, undefined, 1, 2);
await captured("old");
out("method", await new Counter(5).run(2));
await arrow(1);
await local();

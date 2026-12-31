// The frames of `stack` and what console prints of them. The corpus compares with Node, whose paths differ, so the text is
// checked here.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";

const SOURCE = `function deep(n: number): Error {
  if (n > 0) return deep(n - 1);
  return new RangeError("bad");
}
class Mine extends Error {}
class Mine2 extends Mine { constructor() { super("two\\nlines"); } }
class Holder {
  run(kind: number): Error {
    const made = kind === 0 ? deep(1) : kind === 1 ? new Mine2() : Error("called");
    return made;
  }
}
const first = new Holder().run(0);
try { throw first; } catch (e) {
  console.log(e);
  console.log("caught", { inner: e });
}
console.log(new Holder().run(1));
console.log(new Holder().run(2));
try { const n: unknown = 1; (n as string[]).push("x"); } catch (e) { console.log(e); }
const own = new Error("own");
own.stack = "a text of its own";
console.log(own);
console.log(deep(50).stack!.split("\\n").length);
async function inner(): Promise<never> {
  await 0;
  throw new Error("late");
}
async function outer(): Promise<void> { await inner(); }
outer().catch((error: unknown) => {
  const stack = (error as Error).stack!;
  console.log(stack.includes("at inner"), stack.includes("at outer"));
});
setTimeout(() => { throw new Holder().run(2); }, 1);
`;

/** Builds and runs main.ts, the first of `sources`; a second one is worker.ts. */
function run(sources, ...flags) {
  using dir = mkdtempDisposableSync(join(tmpdir(), "error-frames-"));
  const main = join(dir.path, "main.ts"), program = join(dir.path, "main");
  // The files are named from the package, which would otherwise be one that lies above the temporary directory.
  writeFileSync(join(dir.path, "package.json"), '{"name":"error-frames","type":"module"}');
  sources.forEach((source, i) => writeFileSync(join(dir.path, ["main.ts", "worker.ts"][i]), source));
  execFileSync(nativeLith(), ["build", ...flags, main, "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
  return spawnSync(program, { encoding: "utf8" });
}

function output(...flags) {
  const { status, stdout, stderr } = run([SOURCE], ...flags);
  assert.equal(status, 1); // of the last error, which nobody catches
  return stdout + stderr;
}

const DEV = `RangeError: bad
    at deep (main.ts:3:10)
    at deep (main.ts:2:21)
    at Holder.run (main.ts:9:31)
    at <init> (main.ts:13:15)
caught {
  inner: RangeError: bad
      at deep (main.ts:3:10)
      at deep (main.ts:2:21)
      at Holder.run (main.ts:9:31)
      at <init> (main.ts:13:15)
}
Mine2 [Error]: two
lines
    at Holder.run (main.ts:9:54)
    at <init> (main.ts:18:13)
Error: called
    at Holder.run (main.ts:9:68)
    at <init> (main.ts:19:13)
TypeError: value does not match its declared type
    at <init> (main.ts:20:30)
[a text of its own]
11
true false
Uncaught Error: called
    at Holder.run (main.ts:9:68)
    at $arrow1 (main.ts:34:26)
`;

test("an error is printed with the frames that led to `new`", () => {
  assert.equal(output(), DEV);
});

test("a release build has the same frames, those of functions that were copied into their callers too", () => {
  assert.equal(output("--release"), DEV);
});

test("without line tables only the header is printed", () => {
  assert.equal(output("--no-line-tables").split("\n")[0], "[RangeError: bad]");
  assert.doesNotMatch(output("--no-line-tables"), / at /);
});

const JOBS = `function inCallback(): void {
  console.log(new Error("then").stack);
}
async function afterAwait(): Promise<void> {
  await 1;
  [0].forEach((): void => console.log(new Error("forEach").stack));
  await Promise.resolve().then(inCallback);
  queueMicrotask((): void => console.log(new Error("microtask").stack));
  setTimeout((): void => console.log(new Error("timer").stack), 0);
}
afterAwait();
`;

const IN_WORKER = `import { Worker } from "lith:worker";
new Worker(new URL("./worker.ts", import.meta.url));
`;

test("behind the frames of the program neither the job runner of the library nor the thread of a worker is listed", () => {
  for (const [sources, own] of [[[JOBS], /main\.ts:\d+:\d+/], [[IN_WORKER, JOBS], /worker\.ts:\d+:\d+/]]) for (const flags of [[], ["--release"]]) {
    const printed = run(sources, ...flags).stdout;
    const stacks = printed.trim().split(/^(?=Error: )/m);
    assert.equal(stacks.length, 4, printed);
    for (const stack of stacks) assert.match(stack.trimEnd().split("\n").at(-1), own, printed);
  }
});

test("the parent of a worker gets the frames of what nothing caught there", () => {
  const listening = IN_WORKER.trimEnd().replace(/;$/, `.on("error", error => { console.log((error as Error).stack); });\n`);
  for (const flags of [[], ["--release"]]) {
    const { status, stdout, stderr } = run([listening, 'function deep(): never { throw new RangeError("bad"); }\ndeep();\n'], ...flags);
    assert.deepEqual([status, stderr], [0, ""]);
    assert.match(stdout, /^RangeError: bad\n    at deep \(worker\.ts:1:\d+\)\n    at <init> \(worker\.ts:2:\d+\)\n$/);
  }
});

// Callers of an async function after an `await`, compared with what Node prints for the same program.
const ASYNC = `const at = (tag: string): void => console.log("== " + tag + "\\n" + new Error().stack!.split("\\n").slice(1).join("\\n"));
async function leaf(tag: string): Promise<void> {
  await 1;
  at(tag);
}
async function mid(tag: string): Promise<void> {
  await leaf(tag);
}
async function chain(): Promise<void> {
  await mid("chain");
  await mid("second await of the same function");
}
async function twoAwaiters(): Promise<void> {
  const p = leaf("two awaiters");
  const a = async (): Promise<void> => { await p; };
  const b = async (): Promise<void> => { await p; };
  await a();
  await b();
}
async function twice(): Promise<void> {
  const p = leaf("two reactions");
  p.then(() => 0);
  await p;
}
async function returned(): Promise<void> { return leaf("returned"); }
async function overReturned(): Promise<void> { await returned(); }
async function afterThen(): Promise<void> {
  await leaf("then").then(() => 0);
}
async function* values(): AsyncGenerator<number> {
  await 1;
  at("generator");
  yield 1;
}
async function overValues(): Promise<void> {
  for await (const x of values()) void x;
}
async function callback(): Promise<void> {
  await Promise.resolve().then(() => at("then callback"));
}
async function syncBelow(): Promise<void> {
  await 1;
  [1].forEach(function each(): void { at("callback of the library"); });
}
async function deep(n: number): Promise<void> {
  if (n === 0) { await 1; at("ten frames"); return; }
  await deep(n - 1);
}
async function underStream(): Promise<void> {
  const sink = new WritableStream<number>({ async write(): Promise<void> { await 1; at("sink of a stream"); } });
  const source = new ReadableStream<number>({ start(c): void { c.enqueue(1); c.close(); } });
  await source.pipeTo(sink);
}
async function together(): Promise<void> {
  await Promise.all([1, leaf("all")]);
}
async function main(): Promise<void> {
  await together();
  await chain();
  await twoAwaiters();
  await twice();
  await overReturned();
  await afterThen();
  await overValues();
  await callback();
  await syncBelow();
  await deep(15);
  await underStream();
}
main();
`;

/** The named frames of the program, `async name line:column`; of the others only what Node and Lith name alike. */
function named(text) {
  const cases = {};
  let lines;
  for (const line of text.split("\n")) {
    if (line.startsWith("== ")) lines = cases[line.slice(3)] = [];
    const frame = /^ +at (async )?(leaf|mid|chain|twoAwaiters|twice|overReturned|afterThen|values|overValues|callback|syncBelow|deep|underStream|together|main) \(.*:(\d+:\d+)\)$|^ +at (async Promise\.all \(index \d+\))$/.exec(line);
    if (frame?.[4]) {
      lines.push(frame[4]);
      continue;
    }
    // Only the line: of a frame on the stack after a method call (Node gives the column of the name, Lith that of the
    // call), and of the caller in a `for await` (Node gives the column of the variable, Lith that of the statement)
    if (frame) lines.push(`${frame[1] ?? ""}${frame[2]} ${frame[1] && frame[2] !== "overValues" ? frame[3] : frame[3].split(":")[0]}`);
  }
  return cases;
}

for (const flags of [[], ["--release"]]) {
  test(`after an await the callers of an async function are those Node lists ${flags.join(" ")}`, () => {
    using dir = mkdtempDisposableSync(join(tmpdir(), "error-frames-"));
    const main = join(dir.path, "main.ts"), program = join(dir.path, "main");
    writeFileSync(join(dir.path, "package.json"), '{"name":"error-frames","type":"module"}');
    writeFileSync(main, ASYNC);
    execFileSync(nativeLith(), ["build", ...flags, main, "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
    const expected = named(execFileSync(process.execPath, [main], { encoding: "utf8" }));
    assert.equal(expected.chain.length, 4); // Node names the callers: the comparison below says something
    const printed = execFileSync(program, { encoding: "utf8" });
    assert.deepEqual(named(printed), expected);
    assert.doesNotMatch(printed, /src\/async\//); // nor does Node list what runs its jobs
    execFileSync(nativeLith(), ["build", ...flags, "--no-line-tables", main, "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
    assert.doesNotMatch(execFileSync(program, { encoding: "utf8" }), / at /);
  });
}

// The one difference in the list of callers (docs/language/deviations.md #51). The corpus builds without line tables and
// cannot see it.
test("the list of callers ends at Promise.race", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-race-"));
  const main = join(tmp.path, "main.ts"), program = join(tmp.path, "main");
  writeFileSync(main, `async function leaf(): Promise<void> {
  await 1;
  console.log(new Error().stack);
}
async function racing(): Promise<void> { await Promise.race([leaf()]); }
await racing();
`);
  execFileSync(nativeLith(), ["build", main, "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
  const printed = execFileSync(program, { encoding: "utf8" });
  assert.match(printed, / at leaf /);
  assert.doesNotMatch(printed, / at async /);
});

// Every job here is owned by the job runner alone while it runs, and reads itself when it makes an error.
const LIFETIME = `function waste(i: number): number {
  const all: string[] = [];
  for (let k = 0; k < 40; k++) all.push("value " + i + "/" + k);
  return all.length;
}
let seen = 0;
const count = (error: unknown): void => {
  const lines = (error as Error).stack!.split("\\n");
  if (seen++ % 50 === 0) console.log(lines.length > 1, waste(seen), lines[0]);
};
async function lost(i: number): Promise<void> {
  await 1;
  waste(i);
  throw new Error("coroutine " + i);
}
async function over(i: number): Promise<void> { await lost(i); }
for (let i = 0; i < 100; i++) {
  void over(i).catch(count);
  void Promise.resolve().then((): void => { waste(i); throw new Error("reaction " + i); }).catch(count);
  queueMicrotask((): void => { waste(i); count(new Error("callback " + i)); });
}
setTimeout((): void => console.log("errors", seen), 20);
`;

test("the job that runs stays alive while errors read it, with freed memory overwritten", () => {
  for (const flags of [[], ["--release"]]) {
    const plain = run([LIFETIME], ...flags);
    assert.match(plain.stdout, /errors 300/);
    using dir = mkdtempDisposableSync(join(tmpdir(), "error-frames-"));
    const main = join(dir.path, "main.ts"), program = join(dir.path, "main");
    writeFileSync(join(dir.path, "package.json"), '{"name":"error-frames","type":"module"}');
    writeFileSync(main, LIFETIME);
    execFileSync(nativeLith(), ["build", ...flags, main, "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
    const checked = spawnSync(program, { encoding: "utf8", env: { ...process.env, LITH_GC: "stress,verify" } });
    assert.equal(checked.status, 0, checked.stderr);
    assert.equal(checked.stdout, plain.stdout);
  }
});

const BESIDE = {
  "main.ts": `import { Worker } from "lith:worker";

async function leaf(): Promise<string> { await 1; return new Error("main").stack!; }
async function mainCaller(): Promise<string> { return await leaf(); }
const seen = new Set<string>();
let answer = "";
const worker = new Worker(new URL("./worker.ts", import.meta.url));
worker.on("message", (text: unknown): void => { answer = text as string; });
while (answer === "") {
  for (let i = 0; i < 100; i++) seen.add(await mainCaller());
  await new Promise<void>((resolve): void => { setTimeout(resolve, 0); });
}
console.log([...seen].join("\\n"));
console.log(answer);
`,
  "worker.ts": `import { parentPort } from "lith:worker";

async function leaf(): Promise<string> { await 1; return new Error("worker").stack!; }
async function workerCaller(): Promise<string> { return await leaf(); }
const seen = new Set<string>();
for (let i = 0; i < 20000; i++) seen.add(await workerCaller());
parentPort!.postMessage([...seen].join("\\n"));
`,
};

test("a worker has its own running job", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "error-frames-"));
  writeFileSync(join(dir.path, "package.json"), '{"name":"error-frames","type":"module"}');
  for (const [name, text] of Object.entries(BESIDE)) writeFileSync(join(dir.path, name), text);
  const program = join(dir.path, "main");
  execFileSync(nativeLith(), ["build", join(dir.path, "main.ts"), "-o", program], { stdio: ["ignore", "ignore", "inherit"] });
  const lines = execFileSync(program, { encoding: "utf8" }).replace(/:\d+:\d+\)/g, ")").trim().split("\n");
  assert.deepEqual(lines, [
    "Error: main", "    at leaf (main.ts)", "    at async mainCaller (main.ts)", "    at async <init> (main.ts)",
    "Error: worker", "    at leaf (worker.ts)", "    at async workerCaller (worker.ts)", "    at async <init> (worker.ts)",
  ]);
});

// `waiting` is suspended when the program changes, and goes on with its old code; `fresh` is of the new one.
const HOT = `function ready(): boolean {
  return false;
}
const later = (): Promise<void> => new Promise((resolve): void => { setTimeout(resolve, 50); });
async function leaf(tag: string): Promise<void> {
  await 1;
  console.log(new Error(tag).stack);
}
async function waiting(): Promise<void> {
  while (!ready()) await later();
  await leaf("old");
}
async function started(): Promise<void> {
  await waiting();
}
void started();
async function fresh(): Promise<void> {
  await leaf("new");
}
const timer = setInterval((): void => {
  if (!ready()) return;
  clearInterval(timer);
  void fresh();
}, 100);
console.log("running");
`;

test("after a hot replacement the callers have their places in the code that runs", { timeout: 600_000 }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "error-frames-"));
  const main = join(dir.path, "main.ts");
  writeFileSync(join(dir.path, "package.json"), '{"name":"error-frames","type":"module"}');
  writeFileSync(main, HOT);
  const watch = spawn(nativeLith(), ["watch", "--run", main], { stdio: ["ignore", "pipe", "pipe"] });
  let printed = "";
  for (const stream of [watch.stdout, watch.stderr]) stream.on("data", chunk => { printed += chunk; });
  const until = async (pattern) => {
    while (!pattern.test(printed)) {
      assert.equal(watch.exitCode, null, printed);
      await sleep(100);
    }
  };
  try {
    await until(/running/);
    writeFileSync(main, HOT.replace("return false;", "return true;").replace('  await leaf("new");', '\n\n  await leaf("new!");'));
    await until(/Error: old[^]*async started/);
    await until(/Error: new[^]*async fresh.*\n/);
  } finally {
    watch.kill();
  }
  const frames = (tag) => printed.slice(printed.indexOf(`Error: ${tag}`)).split("\n").slice(1, 4)
    .map(line => line.trim().replace(/ \(.*main\.ts:(\d+):\d+\)$/, " $1")).filter(line => line.startsWith("at "));
  assert.deepEqual(frames("old").slice(0, 3), ["at leaf 7", "at async waiting 11", "at async started 14"], printed);
  assert.deepEqual(frames("new").slice(0, 2), ["at leaf 7", "at async fresh 20"], printed);
});

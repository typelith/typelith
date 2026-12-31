// The frames of `stack` and what console prints of them. The corpus compares with Node, whose paths differ, so the text is
// checked here.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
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

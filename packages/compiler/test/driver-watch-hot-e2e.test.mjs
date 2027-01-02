// `lith watch --run`: edits applied to the running program (H1, H3, H4).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { refreshDevObjects } from '../src/driver/pipeline.ts';
import { readLiblithManifest, resolveToolchain } from '../src/driver/project/prefix.ts';
import { openObjCache } from '../src/driver/codegen/llvm-task.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { factoryArchive } from './support/factory-archive.mjs';
import { stopping } from './support/process-group.mjs';
import { compileSource } from './support/front-end.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { COLD_START_MS, spawnWatch, waitForMatch, watchCache, watchDir } from './support/watch-process.mjs';

test('end-to-end watch hot reload: init order, throwing init rollback, cross-dir edit, and stuck-child restart', { timeout: COLD_START_MS + 85000 }, async (t) => {
  factoryArchive();
  const rootDir = watchDir(t, 'lith-watch-e2e-');
  const appDir = join(rootDir, 'app');
  const sharedDir = join(rootDir, 'shared');
  mkdirSync(appDir, { recursive: true });
  mkdirSync(sharedDir, { recursive: true });
  writeFileSync(join(appDir, 'package.json'), '{"name":"watch-e2e","type":"module"}');
  const sharedFile = join(sharedDir, 'helper.ts');
  const mainFile = join(appDir, 'main.ts');
  const initMod = join(appDir, 'init-mod.ts');
  const throwMod = join(appDir, 'throw-mod.ts');

  // Before the watch starts: files written while it runs may arrive as two changes, and each change is a revision.
  writeFileSync(throwMod, 'export function badVal(): number { return 1; }\nthrow new Error("init-boom");\n');
  writeFileSync(sharedFile, 'export function baseVal(): number { return 10; }\n');
  writeFileSync(mainFile, `import { baseVal } from "../shared/helper.js";
const secretOffset = 5;
export function calc(): number {
  try { return baseVal() + 1; } catch (e) { return e instanceof Error ? e.message.length : -1; }
}
const onClick = () => calc();
let last = -1;
setInterval(() => {
  const v = onClick();
  if (v !== last || v === 66) { last = v; console.error("val=" + v); }
}, 10);
`);

  {
    await using w = spawnWatch(mainFile, watchCache());
    await waitForMatch(w.getStderr, /val=11/, COLD_START_MS);
    await waitForMatch(w.getStderr, /\[hot-ready\]/);

    // Writing build output inside appDir/out/tmp must NOT trigger any restart or rebuild error.
    mkdirSync(join(appDir, 'out'), { recursive: true });
    writeFileSync(join(appDir, 'out/tmp'), 'artifact');
    await new Promise((r) => setTimeout(r, 150));

    // Editing ../shared/helper.ts triggers hot reload with ZERO restart!
    writeFileSync(sharedFile, 'export function baseVal(): number { return 20; }\n');
    await waitForMatch(w.getStderr, /val=21/);
    assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);

    // Hot-patched function throwing an Error caught across the patched call boundary
    // exercises end-to-end SEG_EH_FRAME relocation, wire transfer, and __register_frame commit.
    writeFileSync(sharedFile, 'export function baseVal(): number { throw new Error("hot-patched-eh-frame-ok!"); }\n');
    await waitForMatch(w.getStderr, /val=24/);
    assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);

    // Hot-add a new module WITH `const` and `let` globals whose <module_init>
    // calls `baseVal()` modified in the SAME edit, AND read an unexported epoch-0 `const secretOffset`
    // from a newly added arrow closure (mid-watch newly-TDZ'd unexported global) with ZERO [hot-restart]!
    writeFileSync(
      initMod,
      `import { baseVal } from "../shared/helper.js";
const initTag = "init-saw=";
let initBonus = 1;
console.error(initTag + baseVal());
export const initConst = baseVal() + initBonus;
export function bumpBonus(): number { initBonus += 1; return initBonus; }
`,
    );
    writeFileSync(sharedFile, 'export function baseVal(): number { return 30; }\n');
    writeFileSync(mainFile, `import { baseVal } from "../shared/helper.js";
import { initConst, bumpBonus } from "./init-mod.js";
const secretOffset = 5;
function extraHelper(): number { const k = () => secretOffset; return k(); }
export function calc(): number { return baseVal() + initConst + extraHelper() + (bumpBonus() > 0 ? 0 : 0); }
const onClick = () => calc();
let last = -1;
setInterval(() => {
  const v = onClick();
  if (v !== last || v === 66) { last = v; console.error("val=" + v); }
}, 10);
`);
    await waitForMatch(w.getStderr, /init-saw=30/);
    await waitForMatch(w.getStderr, /val=66/);
    assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/, 'new module const/let globals + unexported TDZ + added helper must hot-swap without restart');

    // Canary H2: a live callback must still invoke the last accepted calc (66), not epoch zero or the rejected body (31).
    const beforeAbort = w.getStderr().length;
    writeFileSync(mainFile, `import { baseVal } from "../shared/helper.js";
import { badVal } from "./throw-mod.js";
const secretOffset = 5;
export function calc(): number { return baseVal() + badVal() + (secretOffset - secretOffset); }
const onClick = () => calc();
let last = -1;
setInterval(() => {
  const v = onClick();
  if (v !== last || v === 66) { last = v; console.error("val=" + v); }
}, 10);
`);
    await waitForMatch(w.getStderr, /\[hot-rollback\].*initialization threw/);
    await waitForMatch(w.getStderr, /\[hot-revision\] .*"decision":"rollback"/);
    const afterAbort = w.getStderr().length;
    await waitForMatch(() => w.getStderr().slice(afterAbort), /val=66/);
    assert.doesNotMatch(w.getStderr().slice(beforeAbort), /val=31/); // the shared file alone, applied before main.ts, also gives 31
    assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);
    assert.equal(w.getStderr().match(/Uncaught Error: init-boom/g)?.length, 1, w.getStderr());
    // Recover after fixing the throwing module -> watch stays alive and recovers running!
    writeFileSync(throwMod, 'export function badVal(): number { return 2; }\n');
    await waitForMatch(w.getStderr, /val=32/);
    assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);
    assert.equal(w.getStderr().match(/\[hot-ready\]/g)?.length, 1);
    await waitForMatch(() => w.getStderr().slice(afterAbort), /\[hot-revision\] .*"decision":"apply"/);
    const records = [...w.getStderr().matchAll(/^\[hot-revision\] (.+)$/gm)].map(m => JSON.parse(m[1]));
    const rollback = records.find(r => r.decision === 'rollback');
    assert.equal(rollback.code, 'HOT_ABORTED_INIT');
    assert.ok(rollback.files.includes(realpathSync(mainFile)));
    const phases = rollback.phases.map(p => p.name);
    for (const phase of ['snapshot', 'hir', 'reachability', 'mir', 'emit', 'llvm', 'link', 'transfer', 'ack']) {
      assert.ok(phases.includes(phase), phase);
    }
    assert.ok(rollback.phases.every(p => p.ms >= 0));
    assert.ok(rollback.cache.totalModules > 0);
    const ids = records.flatMap(r => [...r.merged, r.revision]);
    assert.deepEqual(ids, ids.map((_, i) => i + 1));
    assert.equal(records.at(-1).code, 'HOT_APPLIED');
  }

  // Verify background L6 refreshDevObjects propagates explicit `--lib` manifest & toolchain.
  const host = createNodeCliHost();
  const llvm = host.openLlvm();
  try {
    const manifest = readLiblithManifest(host.readFile(factoryArchive()), factoryArchive());
    const tc = resolveToolchain(host, llvm.hostTriple(), { ...host.toolchainOverrides(), liblith: factoryArchive() }, manifest);
    const fe = await compileSource('export function a() { return 1; } console.log(a());', { stdClosure: true });
    const refDir = join(rootDir, 'refresh');
    const objCache = openObjCache(host, watchCache(), '00000000000000000000000000000001');
    const res = await refreshDevObjects(
      { frontend: fe, host, llvm, toolchain: tc, manifest, workDir: refDir, objCache, llvmLevel: 1 },
      new Set(['demo:main.ts']),
    );
    assert.equal(res.objects.length, 1);
    assert.equal(tc.liblith, factoryArchive());
  } finally {
    llvm.close();
  }
});

// The first test filled the cache of the file; each of the others has a project and a process of its own and spends most of its
// time in one thread
describe('edits of a running program', { concurrency: Math.max(1, availableParallelism() - 1) }, () => {

const namedPoint = name => 'class ' + name + ' { x: number; constructor(x: number) { this.x = x; } }';
const point = namedPoint('Point');
const inspectPoint = 'function inspect(k: typeof Point) { return k.name + "/" + k.length + "/" + new k(7).x + "/" + Object.hasOwn(k, "prototype"); }';
const statics = 'class Statics { static twice(n: number) { return n * 2; } static get count() { return 3; } }';
const counter = 'class Counter { static n = 8; }';
const imported = 'import { Point } from "./point.js";';
const matches = 'function matches(x: unknown, k: typeof Point) { return x instanceof k; }';

// Each edit starts with its own image. A restart for one would otherwise supply the next with the missing constructor.
for (const [what, before, initial, after, body, expected, reason] of [
  ['new class', '', '0', point, 'new Point(4).x', '4'],
  ['new class value', '', '0', point + inspectPoint, 'inspect(Point)', 'Point/1/7/true'],
  ['first use as a value', point, 'new Point(2).x', point + inspectPoint, 'inspect(Point)', 'Point/1/7/true'],
  ['instanceof a named class', '', '0', point, 'new Point(1) instanceof Point', 'true'],
  ['instanceof a class value', '', '0', point + matches, 'matches(new Point(1), Point) + "/" + matches({}, Point)', 'true/false'],
  ['two new constructors passed to an existing instanceof', point + matches, 'matches(new Point(1), Point)',
    point + matches + namedPoint('A') + namedPoint('B'), 'matches(new A(1), A) + "/" + matches(new A(1), B) + "/" + matches(new B(1), B)', 'true/false/true'],
  ['static method and getter', '', '0', statics + 'function read(k: typeof Statics) { const f = k.twice; return f(k.count); }', 'read(Statics)', '6'],
  ['static field', counter, 'Counter.n', counter + 'function read(k: typeof Counter) { return k.n + 1; }', 'read(Counter)', '9'],
  ['new static initializer', '', '0', counter, 'Counter.n', '8', 'module_init'],
  ['static field in a new module', '', '0', 'import { Counter } from "./counter.js"; function read(k: typeof Counter) { return k.n; }', 'read(Counter)', '8', 'static_field'],
  ['subclass', point, 'new Point(2).x', point + 'class Child extends Point {}', 'new Child(5).x', '5', 'inheritance'],
  ['imported class value', '', '0', imported + inspectPoint, 'inspect(Point)', 'Point/1/7/true'],
]) test('watch edit with ' + what, { timeout: COLD_START_MS + 60000 }, async t => {
  const dir = watchDir(t, 'lith-watch-class-'), main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'point.ts'), 'export ' + point);
  writeFileSync(join(dir, 'counter.ts'), 'export ' + counter);
  const edit = (decl, expr) => writeFileSync(main, `${decl}
function probe(): string { return String(${expr}); }
let last = "";
setInterval(() => {
  const s = probe();
  if (s !== last) { last = s; console.error("probe=" + s); }
}, 10);`);
  edit(before, initial);
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /^probe=.+$/m, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  const at = w.getStderr().length, log = () => w.getStderr().slice(at);
  edit(after, body);
  const trace = await waitForMatch(log, /^\[hot-revision\] .*\n/m);
  const record = JSON.parse(/^\[hot-revision\] (.+)$/m.exec(trace)[1]);
  assert.equal(record.code, reason ?? 'HOT_APPLIED', trace);
  assert.equal(record.decision, reason ? 'restart' : 'apply', trace);
  const output = await waitForMatch(log, /^probe=.+\n/m);
  assert.equal(/^probe=(.+)$/m.exec(output)[1], expected, output);
});

test('watch swaps a dependency body and matches an uncached cold run', { timeout: COLD_START_MS * 2 + 30000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-parity-');
  const main = join(dir, 'main.ts');
  const dep = join(dir, 'color.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-parity","type":"module"}');
  const edit = n => writeFileSync(dep, `export function color(): number { return ${n}; }\n`);
  edit(32);
  writeFileSync(main, `import { color } from "./color.js";
let previous = -1;
setInterval(() => {
  const n = color();
  if (n !== previous) { previous = n; console.error("color=" + n); }
}, 5);`);
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /color=32/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  edit(42);
  await waitForMatch(w.getStderr, /color=42/);
  edit(132);
  await waitForMatch(w.getStderr, /color=132/);
  const cold = spawn(nativeLith(), ['run', main, '--no-cache', '--jobs', '2'], {
    stdio: ['ignore', 'ignore', 'pipe'], detached: true,
    });
    {
      await using _watch = stopping(cold);
      let output = '';
      cold.stderr.on('data', chunk => { output += chunk; });
      await waitForMatch(() => output, /^color=.*\n/m, COLD_START_MS);
      const colors = text => text.match(/^color=.*$/gm);
      assert.deepEqual(colors(w.getStderr()), ['color=32', 'color=42', 'color=132']);
      assert.deepEqual(colors(output), colors(w.getStderr()).slice(-1));
      assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);
    }
});

// An error object has no `stack` (deviation #51): the frames are in the report of an uncaught one, which ends the
// program. So each number of patches has a run of its own.
test('compiler errors follow the replacement body across hot generations', { timeout: COLD_START_MS * 3 + 130000 }, async t => {
  for (const [edits, line] of [[[], 2], [[2], 4], [[2, 1], 3]]) {
    const dir = watchDir(t, 'lith-hot-errors-');
    const main = join(dir, 'main.ts');
    // A patch of a module of its own starts the failing call, so the frames are those of `read` as it was left.
    const fail = value => writeFileSync(join(dir, 'fail.ts'), `export function fail(): boolean { return ${value}; }`);
    fail(false);
    // Each version reads another element, on another line.
    const edit = n => writeFileSync(join(dir, 'read.ts'), `export function read(xs: number[]): number {
${"\n".repeat(n)}  return xs[${n}]! + 1;
}`);
    edit(0);
    writeFileSync(main, `import { fail } from "./fail.js";
import { read } from "./read.js";
let last = 0;
setInterval(() => {
  if (fail()) read([]);
  const version = read([0, 1, 2]);
  if (version !== last) { last = version; console.error("version=" + version); }
}, 10);`);
    await using w = spawnWatch(main, watchCache());
    await waitForMatch(w.getStderr, /version=1\b/, COLD_START_MS);
    await waitForMatch(w.getStderr, /\[hot-ready\]/);
    for (const n of edits) {
      edit(n);
      await waitForMatch(w.getStderr, new RegExp(`version=${n + 1}\\b`));
    }
    assert.doesNotMatch(w.getStderr(), /\[hot-(restart|rollback)\]/);
    fail(true);
    // Function, file, line and column of the version that runs.
    await waitForMatch(w.getStderr, new RegExp(`expected a number, got undefined[\\s\\S]*\\n +at read \\(\\S*read\\.ts:${line}:\\d+\\)`));
  }
});

test('watch follows an edit of the export clause alone', { timeout: COLD_START_MS * 2 + 30000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-export-');
  const main = join(dir, 'main.ts');
  const dep = join(dir, 'color.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-export","type":"module"}');
  const edit = clause => writeFileSync(dep, `function red(): string { return "red"; }
function blue(): string { return "blue"; }
${clause}
`);
  edit('export { red, blue };');
  writeFileSync(main, `import { red } from "./color.js";
let previous = "";
setInterval(() => {
  const n = red();
  if (n !== previous) { previous = n; console.error("color=" + n); }
}, 5);`);
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /color=red/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  edit('export { blue as red, red as blue };');
  await waitForMatch(w.getStderr, /color=blue/, COLD_START_MS);
});

test('a newly registered literal stays plain across watch and postMessage', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-plain-');
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-plain","type":"module"}');
  writeFileSync(join(dir, 'worker.ts'), `import { parentPort } from "lith:worker";
parentPort!.on("message", (m: unknown) => {
  parentPort!.postMessage(JSON.stringify(m));
  parentPort!.close();
});`);
    const edit = key => writeFileSync(main, `import { Worker } from "lith:worker";
function make(): object { return { ${key}: 41 }; }
let last = "";
const timer = setInterval(() => {
  const o = make();
  const key = Object.keys(o)[0]!;
  if (key === last) return;
  last = key;
  try { console.error("plain", key, Reflect.set(o, key, 42)); }
  catch { console.error("rejected", key); }
  console.log(o);
  console.error("json=" + JSON.stringify(o));
  console.error("constructor", key, (o as unknown as { constructor: unknown }).constructor === Object);
  // This watch host admits patches only while the main isolate is alone.
  if (key !== "original") {
    clearInterval(timer);
    const worker = new Worker(new URL("./worker.ts", import.meta.url));
    worker.on("message", (m: unknown) => console.error("echo=" + (m as string)));
    worker.postMessage(o);
  }
}, 10);`);
    edit('original');
    await using w = spawnWatch(main, watchCache());
    await waitForMatch(w.getStderr, /json=\{"original":42\}/, COLD_START_MS);
    await waitForMatch(w.getStderr, /\[hot-ready\]/);
    edit('patchedField');
    const log = await waitForMatch(w.getStderr, /echo=\{"patchedField":/);
    assert.doesNotMatch(log, /\[hot-(restart|rollback)\]/);
    assert.match(log, /plain patchedField true/);
    assert.match(log, /constructor original true/);
    assert.match(log, /constructor patchedField true/);
    assert.match(log, /json=\{"patchedField":42\}/);
    assert.deepEqual(JSON.parse(log.match(/echo=(\{"patchedField":.*\})/)[1]), { patchedField: 42 });
    await waitForMatch(w.getStdout, /\{ patchedField: 42 \}/);
});

test('H-3: main-only slots and globals can change with a live Worker, its shared import requires restart',
  { timeout: COLD_START_MS + 100000 }, async (t) => {
    const dir = watchDir(t, 'lith-hot-worker-');
    const main = join(dir, 'main.ts'), view = join(dir, 'view.ts'), shared = join(dir, 'shared.ts');
    writeFileSync(join(dir, 'package.json'), '{"name":"hot-worker","type":"module"}');
    writeFileSync(shared, 'export function shared(): number { return 7; }\n');
    writeFileSync(view, 'export function value(): number { return 1; }\n');
    writeFileSync(join(dir, 'worker.ts'), `import { parentPort } from "lith:worker";
import { shared } from "./shared.js";
const port = parentPort!;
port.on("message", (_m: unknown) => port.postMessage(shared()));
port.postMessage(shared());
`);
    writeFileSync(main, `import { Worker } from "lith:worker";
import { shared } from "./shared.js";
import { value } from "./view.js";
const first = new Worker(new URL("./worker.ts", import.meta.url));
first.on("message", (v: unknown) => console.error("first=" + (v as number) + " value=" + value()));
let last = 0;
setInterval(() => {
  const n = value();
  if (n !== last) {
    last = n;
    first.postMessage(shared());
    if (n === 3) {
      const next = new Worker(new URL("./worker.ts", import.meta.url));
      next.on("message", (v: unknown) => console.error("second=" + (v as number)));
    }
  }
}, 10);
`);
    await using w = spawnWatch(main, watchCache());
    await waitForMatch(w.getStderr, /first=7 value=1/, COLD_START_MS);
    await waitForMatch(w.getStderr, /\[hot-ready\]/);
    writeFileSync(view, 'export function value(): number { return 2; }\n');
    await waitForMatch(w.getStderr, /first=7 value=2/);
    writeFileSync(join(dir, 'bonus.ts'), 'let n = 3; export function bonus() { return n; }\n');
    writeFileSync(view, 'import { bonus } from "./bonus.js"; export function value(): number { return bonus(); }\n');
    await waitForMatch(w.getStderr, /first=7 value=3/);
    await waitForMatch(w.getStderr, /second=7/);
    assert.doesNotMatch(w.getStderr(), /\[hot-(restart|rollback)\]/);
    await waitForMatch(w.getStderr, /"code":"HOT_APPLIED"[\s\S]*"code":"HOT_APPLIED"/);
    assert.equal(w.getStderr().match(/"code":"HOT_APPLIED"/g)?.length, 2, w.getStderr());
    writeFileSync(shared, 'export function shared(): number { return 8; }\n');
    await waitForMatch(w.getStderr, /"code":"HOT_RESTART_ISOLATES"/);
    await waitForMatch(w.getStderr, /first=8 value=3/);
    await waitForMatch(w.getStderr, /\[hot-ready\][\s\S]*\[hot-ready\]/);
    assert.equal(w.getStderr().match(/\[hot-ready\]/g)?.length, 2);
  });

test('a function a patch adds takes properties of its own; one a live Worker could reach requires restart (BE-11)',
  { timeout: COLD_START_MS + 100000 }, async (t) => {
    const dir = watchDir(t, 'lith-hot-new-function-');
    const main = join(dir, 'main.ts'), view = join(dir, 'view.ts'), shared = join(dir, 'shared.ts');
    writeFileSync(join(dir, 'package.json'), '{"name":"hot-new-function","type":"module"}');
    writeFileSync(join(dir, 'named.ts'), `type Named = (() => number) & { label?: string };
export function mark(f: () => number, label: string): string { const m = f as Named; const old = m.label; m.label = label; return old + ">" + m.label; }
`);
    writeFileSync(shared, 'export function shared(): number { return 7; }\n');
    const viewOf = (body, extra = '') => `import { mark } from "./named.js";\n${extra}function old(): number { return 1; }\nexport function value(): string { ${body} }\n`;
    writeFileSync(view, viewOf('return "v1 " + mark(old, "a");'));
    writeFileSync(join(dir, 'worker.ts'), `import { parentPort } from "lith:worker";
import { shared } from "./shared.js";
parentPort!.on("message", (_m: unknown) => parentPort!.postMessage(shared()));
parentPort!.postMessage(shared());
`);
    writeFileSync(main, `import { Worker } from "lith:worker";
import { value } from "./view.js";
import { shared } from "./shared.js";
new Worker(new URL("./worker.ts", import.meta.url)).on("message", (v: unknown) => console.error("worker=" + (v as number)));
let last = "";
setInterval(() => {
  let s = "";
  try { s = value() + " " + shared(); } catch (e) { s = String(e); }
  if (s !== last) { last = s; console.error("value=" + s); }
}, 10);
`);
    await using w = spawnWatch(main, watchCache());
    await waitForMatch(w.getStderr, /value=v1 a>a 7/, COLD_START_MS);
    await waitForMatch(w.getStderr, /worker=7[\s\S]*\[hot-ready\]|\[hot-ready\][\s\S]*worker=7/);
    writeFileSync(view, viewOf('return "v2 " + mark(added, "b") + " " + mark(old, "a");', 'function added(): number { return 2; }\n'));
    await waitForMatch(w.getStderr, /value=v2 b>b a>a 7/);
    assert.match(w.getStderr(), /value=v2 undefined>b a>a 7/, 'the function starts without the property');
    // the function stays the same object over the next patch of its body
    writeFileSync(view, viewOf('return "v3 " + mark(added, "c") + " " + added();', 'function added(): number { return 3; }\n'));
    await waitForMatch(w.getStderr, /value=v3 c>c 3 7/);
    assert.match(w.getStderr(), /value=v3 b>c 3 7/);
    assert.doesNotMatch(w.getStderr(), /TypeError|\[hot-(restart|rollback)\]/);
    writeFileSync(shared, 'function more(): number { return 8; }\nconst call = (f: () => number): number => f();\nexport function shared(): number { return call(more); }\n');
    await waitForMatch(w.getStderr, /"code":"HOT_RESTART_ISOLATES"|\[hot-restart\]/);
    await waitForMatch(w.getStderr, /worker=8/);
  });

test('H1 old closures retain the original environment while fresh calls and selectors bind new code',
  { timeout: COLD_START_MS + 90000 }, async (t) => {
    const dir = watchDir(t, 'lith-hot-generations-');
    const main = join(dir, 'main.ts');
    writeFileSync(join(dir, 'package.json'), '{"name":"generations","type":"module"}');
    const source = (expr, extra = '', sel = 'm') => `
class A { m() { return 1; } n() { return 2; } }
class B extends A { override m() { return 3; } override n() { return 4; } }
const xs: A[] = [new A(), new B()];
function invoke(i: number) { return xs[i]!.${sel}(); }
function maker(a: number, b: number) { return () => ${expr}; }
const saved = maker(11, 20);
${extra}
function value() { return maker(5, 30)() + invoke(1); }
let last = -1;
setInterval(() => {
  const n = value();
  if (n !== last) { last = n; console.error('old=' + saved() + ' fresh=' + n); }
}, 10);`;
    writeFileSync(main, source('a'));
    await using w = spawnWatch(main, watchCache());
    await waitForMatch(w.getStderr, /old=11 fresh=8/, COLD_START_MS);
    await waitForMatch(w.getStderr, /\[hot-ready\]/);
    writeFileSync(main, source('a + b'));
    await waitForMatch(w.getStderr, /old=11 fresh=38/);
    writeFileSync(main, source('b'));
    await waitForMatch(w.getStderr, /old=11 fresh=33/);
    writeFileSync(main, source('a', '', 'n'));
    await waitForMatch(w.getStderr, /old=11 fresh=9/);
    writeFileSync(main, source('a + new Point().x', 'class Point { x = 40; }', 'n'));
    await waitForMatch(w.getStderr, /old=11 fresh=49/);
    assert.doesNotMatch(w.getStderr(), /\[hot-(restart|rollback)\]/);
  });

test('H1 literal getter captures are private to their original tid', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-hot-literal-');
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"literal-environments","type":"module"}');
  const source = expr => `function make(a: number, b: number) { return { get value() { return ${expr}; } }; }
const saved = make(3, 4);
function read() { return make(10, 20).value; }
let last = 0;
setInterval(() => {
  const n = read();
  if (n !== last) { last = n; console.error("saved=" + saved.value + " current=" + n); }
}, 5);`;
  writeFileSync(main, source('a + b'));
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /saved=7 current=30/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(main, source('b'));
  await waitForMatch(w.getStderr, /saved=7 current=20/);
  writeFileSync(main, source('a'));
  await waitForMatch(w.getStderr, /saved=7 current=10/);
  assert.doesNotMatch(w.getStderr(), /\[hot-(restart|rollback)\]/);
});

test('H3 live singleton keeps its slots, defaults and class across layout generations', { timeout: COLD_START_MS + 130000 }, async (t) => {
  const dir = watchDir(t, 'lith-hot-layout-');
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"layout","type":"module"}');
  const source = (fields, body) => `
class Parent { parent = 11; }
class Other { unrelated = 5; }
class A extends Parent { ${fields} constructor() { super(); ${fields.includes("required") ? "this.required = String(1);" : ""} } }
function make() { return new A(); }
const old = make();
function inspect(a: A, ctor: typeof A): string {
  ${body}
}
let last = "";
setInterval(() => {
  try {
    const msg = inspect(old, A);
    if (last !== msg) { last = msg; console.error("seen=" + msg); }
  } catch (e) { console.error("caught=" + String(e)); }
}, 25);`;
  writeFileSync(main, source('removed = 12; x: number = 7; wide: number | string = 8;', 'a.x = 41; return a instanceof Other ? "wrong" : "start" + a.removed;'));
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /seen=start12/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(main, source('label = ""; x: string | number = 1; extra = 3; open = false; opt?: number; wide = 1; absent: null | number = null;',
    `const n = a.extra;
       if (n === 3) {
         if (a.x !== 41 || a.wide !== 8 || a.absent !== null) return "lost";
         a.extra = 19; a.x = 42; a.wide = 9;
       }
       const b = make();
       if (!(b instanceof Parent) || !(a instanceof Parent) || b instanceof Other || b.parent !== 11) return "lineage";
       return "wide/" + n + "/" + a.extra + "/" + a.x + "/" + a.label + "/" + a.open + "/" + a.opt
        + "/" + (a instanceof A) + "/" + (b instanceof A) + "/" + (b instanceof ctor) + "/" + b.extra;`));
  await waitForMatch(w.getStderr, /seen=wide\/3\/19\/42\/\/false\/undefined\/true\/true\/true\/3/);
  await waitForMatch(w.getStderr, /seen=wide\/19\/19/);
  writeFileSync(main, source('x: string | number = 1; wide = 2;', 'a.x = "incompatible"; return "bad/write";'));
  await waitForMatch(w.getStderr, /caught=HotReloadLayoutError: incompatible field x/);
  writeFileSync(main, source('x: number = 2; extra = 5;',
    'return "narrow/" + a.x + "/" + a.extra + "/" + (new A() instanceof ctor);'));
  await waitForMatch(w.getStderr, /seen=narrow\/42\/19\/true/);
  writeFileSync(main, source('x = 2; required: string;', 'return "bad/" + a.required;'));
  await waitForMatch(w.getStderr, /caught=.*HotReloadLayoutError.*required/);
  assert.doesNotMatch(w.getStderr(), /seen=bad|\[hot-(restart|rollback)\]/);
});

// A field read on an instance of a subclass asks its type number only after a patch has changed a layout. This starts before any
// such patch and moves fields under a live instance, in the base and in the subclass.
test('a base class and its subclass change their fields under a live instance', { timeout: COLD_START_MS + 130000 }, async (t) => {
  const dir = watchDir(t, 'lith-hot-subclass-');
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"subclass-layout","type":"module"}');
  const source = (base, leaf, body) => `
class Base { ${base} }
class Leaf extends Base { ${leaf} }
const old = new Leaf();
function inspect(x: Base, y: Leaf): string {
  ${body}
}
let last = "";
setInterval(() => {
  try {
    const msg = inspect(old, old);
    if (last !== msg) { last = msg; console.error("seen=" + msg); }
  } catch (e) { console.error("caught=" + String(e)); }
}, 25);`;
  writeFileSync(main, source('a: number = 1; b: number = 2;', 'c: number = 3;', 'x.a = 10; x.b = 20; y.c = 30; return "start";'));
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /seen=start/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(main, source('a: number = 1; b: number = 2;', 'c: number = 3;', 'return "same/" + x.a + "/" + x.b + "/" + y.c;'));
  await waitForMatch(w.getStderr, /seen=same\/10\/20\/30/);
  writeFileSync(main, source('n: number = 5; b: number = 2; a: number = 1;', 'c: number = 3;', 'return "base/" + x.a + "/" + x.b + "/" + x.n + "/" + y.c;'));
  await waitForMatch(w.getStderr, /seen=base\/10\/20\/5\/30/);
  writeFileSync(main, source('n: number = 5; b: number = 2; a: number = 1;', 'd: number = 7; c: number = 3;',
    'x.b = 21; return "leaf/" + x.a + "/" + y.b + "/" + y.c + "/" + y.d;'));
  await waitForMatch(w.getStderr, /seen=leaf\/10\/21\/30\/7/);
  writeFileSync(main, source('a: number = 1; b: number = 2;', 'c: number = 3;', 'return "removed/" + x.a + "/" + x.b + "/" + y.c;'));
  await waitForMatch(w.getStderr, /seen=removed\/10\/21\/30/);
  assert.doesNotMatch(w.getStderr(), /caught=|\[hot-(restart|rollback)\]/);
});

test('a new archive of the project is announced', { timeout: COLD_START_MS + 60000 }, async t => {
  const dir = watchDir(t, 'lith-hot-archive-'), main = join(dir, 'main.ts'), archive = join(dir, 'runtime.a');
  writeFileSync(main, 'setInterval(() => console.error("running"), 50);');
  copyFileSync(factoryArchive(), archive);
  await using w = spawnWatch(main, watchCache(), ['--lib', archive]);
  await waitForMatch(w.getStderr, /\[hot-ready\]/, COLD_START_MS);
  writeFileSync(archive, readFileSync(archive));
  await waitForMatch(w.getStderr, /\[hot-notice\] .*runtime\.a changed; run lith watch again/);
});

test('H4 imported slots and folded reads update together, roll back and recover before a real restart',
  { timeout: COLD_START_MS + 60000 }, async (t) => {
    const dir = watchDir(t, 'lith-hot-constants-');
    const main = join(dir, 'main.ts'), config = join(dir, 'config.ts');
    writeFileSync(join(dir, 'package.json'), '{"name":"constants","type":"module"}');
    const source = (n, extra = '') => `
export const offset: number = ${n};
export function folded() { return offset + 10; }
console.error("started");
${extra}`;
    writeFileSync(config, source(1));
    writeFileSync(main, `
import { offset, folded } from "./config.js";
setInterval(() => console.error("reading=" + offset + "/" + folded()), 30);`);
    // Before the watch starts: files written while it runs may arrive as two changes, and each change is a revision.
    writeFileSync(join(dir, 'first.ts'), 'import { offset } from "./config.js"; export const staged = offset + 10;');
    writeFileSync(join(dir, 'bad.ts'), 'import { offset } from "./config.js"; import { staged } from "./first.js"; console.error("candidate=" + offset + "/" + staged); throw new Error("bad initializer"); export function added() { return 1; }');
    const archive = join(watchDir(t, 'lith-hot-constants-lib-'), 'liblith.a');
    symlinkSync(factoryArchive(), archive);
    await using w = spawnWatch(main, watchCache(), ['--lib', archive]);
    await waitForMatch(w.getStderr, /reading=1\/11/, COLD_START_MS);
    await waitForMatch(w.getStderr, /\[hot-ready\]/);
    writeFileSync(config, source(2));
    await waitForMatch(w.getStderr, /reading=2\/12/);
    writeFileSync(config, source(3, 'import { added } from "./bad.js"; export function use() { return added(); }'));
    await waitForMatch(w.getStderr, /\[hot-rollback\]/);
    assert.match(w.getStderr(), /candidate=3\/13/);
    assert.equal(w.getStderr().match(/Uncaught Error: bad initializer/g)?.length, 1);
    const after = w.getStderr().length;
    await waitForMatch(() => w.getStderr().slice(after), /reading=2\/12/);
    writeFileSync(config, source(4));
    await waitForMatch(w.getStderr, /reading=4\/14/);
    assert.equal(w.getStderr().match(/^started$/gm)?.length, 1);
    assert.doesNotMatch(w.getStderr(), /reading=3|\[hot-restart\]/);
    // Fail the real linker after admission. The old process must keep ticking.
    rmSync(archive);
    writeFileSync(config, source(5, 'console.error("broken link");'));
    await waitForMatch(w.getStderr, /\[hot-revision\] .*"code":"rebuild_failed"/);
    const failed = w.getStderr().length;
    await waitForMatch(() => w.getStderr().slice(failed), /reading=4\/14/);
    symlinkSync(factoryArchive(), archive);
    writeFileSync(config, source(5, 'console.error("new effect");'));
    await waitForMatch(w.getStderr, /reading=5\/15/);
    const trace = await waitForMatch(w.getStderr, /\[hot-revision\] .*"decision":"restart"/);
    const record = JSON.parse(trace.split('\n').find(l => l.startsWith('[hot-revision] ') && l.includes('"decision":"restart"')).slice(15));
    assert.equal(record.code, 'module_init');
    assert.deepEqual(record.phases.slice(-5).map(p => p.name), ['rebuild', 'relink', 'preflight', 'stop', 'start']);
  });

test('asset-only edits notify the live process and subsequent fetch reads new bytes', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-asset-');
  const main = join(dir, 'main.ts');
  const image = join(dir, 'a.png');
  writeFileSync(image, 'before');
  const source = `import uri from "./a.png";
    let last = "";
    async function read() {
      const text = await (await fetch(uri)).text();
      if (text !== last) { last = text; console.error("asset=" + last); }
    }
    setInterval(() => { read(); }, 100);`;
  writeFileSync(main, source);
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /asset=before/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(image, 'after');
  await waitForMatch(w.getStderr, /asset=after/);
  await waitForMatch(w.getStderr, /"code":"HOT_APPLIED"/);
  // An asset saved while the sources do not compile is announced by the round that compiles again
  writeFileSync(main, source + "(");
  await waitForMatch(w.getStderr, /"decision":"error","code":"compile"/);
  const failed = w.getStderr().length;
  writeFileSync(image, 'later');
  await waitForMatch(() => w.getStderr().slice(failed), /"decision":"error","code":"compile"/);
  const later = w.getStderr().length;
  writeFileSync(main, source);
  // macOS can report one save of the image twice, and the second report may have its round before the one of main.ts: that one fails again
  const text = await waitForMatch(() => w.getStderr().slice(later), /\[hot-revision\] .*"code":"HOT_APPLIED".*\n/);
  const rounds = [...text.matchAll(/^\[hot-revision\] (.+)$/gm)].map(m => JSON.parse(m[1]));
  const applied = rounds.findIndex(r => r.code === "HOT_APPLIED");
  assert.ok(rounds.slice(0, applied).every(r => r.code === "compile" && r.files.every(file => file === realpathSync(image))), text);
  assert.ok(rounds[applied].files.includes(realpathSync(main)), text);
  // The patched program goes on: its coroutines are instances of a subclass with internal fields of the library
  writeFileSync(image, 'last');
  await waitForMatch(w.getStderr, /asset=last/);
  assert.doesNotMatch(w.getStderr(), /\[hot-(restart|rollback)\]/);
});

test('an asset link that leads to another file is in the program after the next edit', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-asset-link-');
  const main = join(dir, 'main.ts');
  const link = name => { rmSync(join(dir, 'logo.bin'), { force: true }); symlinkSync(join(dir, name), join(dir, 'logo.bin')); };
  for (const name of ['a.bin', 'b.bin']) writeFileSync(join(dir, name), 'bytes of ' + name);
  link('a.bin');
  const source = n => `import uri from "./logo.bin";
    let last = "";
    async function read() {
      const text = "asset ${n}=" + await (await fetch(uri)).text();
      if (text !== last) { last = text; console.error(last); }
    }
    setInterval(() => { read(); }, 50);`;
  writeFileSync(main, source(1));
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /asset 1=bytes of a\.bin/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  link('b.bin');
  writeFileSync(main, source(2));
  const text = await waitForMatch(w.getStderr, /asset 2=.*\n/);
  // An event about the link of its own may come before the edit is applied, never after it
  await waitForMatch(w.getStderr, /asset 2=bytes of b\.bin/, 10000);
  assert.doesNotMatch(text, /asset 2=bytes of a/);
});

test('writing a frozen object is the same TypeError before and after its class changes', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-hot-frozen-');
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"frozen","type":"module"}');
  const model = join(dir, 'model.ts');
  const source = extra => `
    export class A { x = 1; ${extra} }
    export function make() { const a = new A(); Object.freeze(a); return a; }
    export function version() { return ${extra ? 2 : 1}; }
    export function update(a: A) { a.x = ${extra ? 3 : 2}; }`;
  writeFileSync(model, source(''));
  writeFileSync(main, `
    import { make, update, version } from "./model.js";
    const old = make();
    setInterval(() => {
      try { update(old); }
      catch (e) { if (e instanceof TypeError) console.error("frozen=" + e.name + "/" + old.x + "/" + version()); }
    }, 30);`);
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /frozen=TypeError\/1\/1/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(model, source('y = 2;'));
  // Not HotReloadLayoutError: as a release build and Node say it. An object that is not frozen gets that one (above).
  assert.doesNotMatch(await waitForMatch(w.getStderr, /frozen=\w+\/1\/2/), /HotReloadLayoutError/);
  assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);
});

test('a new initializer that can mutate a resident object requires restart before publication', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-hot-effects-');
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"effects","type":"module"}');
  writeFileSync(join(dir, 'state.ts'), 'class State { x = 1; } export const state = new State(); export function mutate() { state.x = 9; }');
  const original = `import { state } from "./state.js";
    setInterval(() => console.error("resident=" + state.x), 25);`;
  writeFileSync(main, original);
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /resident=1/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(join(dir, 'effect.ts'), 'import { mutate } from "./state.js"; mutate(); export const n = 2;');
  writeFileSync(join(dir, 'bad.ts'), 'import { n } from "./effect.js"; throw new Error("later"); export function added() { return n; }');
  writeFileSync(main, 'import { added } from "./bad.js"; export function use() { return added(); }\n' + original);
  const log = await waitForMatch(w.getStderr, /\[hot-(restart|rollback)\]/);
  assert.match(log, /\[hot-restart\].*module_init_effect/);
  assert.doesNotMatch(log, /resident=9/);
});

}); // describe

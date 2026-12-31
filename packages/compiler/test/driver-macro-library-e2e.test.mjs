// The macro program of the native lith is a cached shared library that the compiler loads: what a build does when the file is
// being made by another build, was cut, or holds a macro that throws.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { factoryArchive } from './support/factory-archive.mjs';
import { COLD_START_MS } from './support/watch-process.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';

const root = mkdtempSync(join(tmpdir(), 'lith-macro-library-'));
const cache = join(root, 'cache');
after(() => rmSync(root, { recursive: true, force: true }));

function app(name, macro) {
  const dir = join(root, name), pkg = join(dir, 'node_modules', 'greet-macro');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: 'greet-macro', type: 'module', exports: { './api': './api.ts' },
  }));
  writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
  writeFileSync(join(pkg, 'macro.ts'), `${macro}
`);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, type: 'module', dependencies: { 'greet-macro': '0.0.0' } }));
  writeFileSync(join(dir, 'main.ts'), 'import { greeting } from "greet-macro/api";\nconsole.log(greeting());\n');
  return dir;
}
const GREET = 'import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), "expanded")); }';

const run = (command, args, env) => new Promise(resolve => execFile(command, args, { env, maxBuffer: 16 << 20 },
  (error, stdout, stderr) => resolve({ status: error === null ? 0 : error.code ?? error.signal, stdout, stderr })));
let archive;
const command = (dir, output, into) => [nativeLith(), ['build', join(dir, 'main.ts'), '--jobs', '2', '--cache-dir', into, '-o', join(dir, output)],
  { ...process.env, LITH_TIMING: '1', LITH_LIBLITH_A: archive ??= factoryArchive() }];
const build = (dir, output, into = cache) => run(...command(dir, output, into));
/** How many of the builds compiled the macro program. */
const compiled = results => results.filter(({ stderr }) => stderr.includes('macro timing (cold)')).length;
const libraries = () => readdirSync(cache, { recursive: true }).filter(name => name.endsWith('.so')).map(name => join(cache, name));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
async function prints(dir, output) {
  const result = await run(join(dir, output), [], process.env);
  assert.equal(result.stdout, 'expanded\n', result.stderr);
}

describe('the cached macro library', { skip: process.platform === 'win32' && 'requires Linux or macOS: no macro library has run on Windows' }, () => {
  test('of six builds that need it at once one makes it, and only its owner can read it', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('greet-app', GREET);
    const results = await Promise.all(['one', 'two', '3rd', '4th', '5th', '6th'].map(output => build(dir, output)));
    for (const result of results) assert.equal(result.status, 0, result.stderr);
    assert.equal(compiled(results), 1);
    assert.equal(results.filter(({ stderr }) => stderr.includes('lith: waiting for another build that compiles the same macros\n')).length, 5);
    await prints(dir, 'one');
    await prints(dir, 'two');
    const made = libraries();
    assert.ok(made.length >= 1);
    for (const file of made) {
      assert.equal(basename(file), digest(file) + '.so');
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.equal(statSync(join(cache, 'lith-tier0')).mode & 0o077, 0);
    }
  });

  test('a build that is killed while it makes the program holds nobody up', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('killed-app', GREET), into = join(root, 'cache-killed'), locks = join(into, 'lith-tier0/v3/locks');
    const [file, args, env] = command(dir, 'killed', into), first = spawn(file, args, { env, stdio: 'ignore' }), gone = new Promise(done => first.once('exit', done));
    while (!existsSync(locks) || readdirSync(locks).length === 0) {
      assert.equal(first.exitCode, null, 'it ended without a lock');
      await sleep(10);
    }
    const others = Promise.all([build(dir, 'seven', into), build(dir, 'eight', into)]);
    await sleep(500);
    assert.equal(first.exitCode, null, 'it still compiles');
    first.kill('SIGKILL');
    await gone;
    const results = await others;
    for (const result of results) assert.equal(result.status, 0, result.stderr);
    assert.equal(compiled(results), 1);
  });

  test('builds of a macro that does not compile all say so, one after the other', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('broken-app', GREET.replace('"expanded"', '3'));
    for (const result of await Promise.all([build(dir, 'nine'), build(dir, 'ten')])) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /TS2345/);
    }
  });

  test('without a place for the lock a build does not wait', { timeout: COLD_START_MS * 2, skip: process.getuid?.() === 0 && 'root writes everywhere' }, async () => {
    const dir = app('locked-app', GREET), into = join(root, 'cache-closed'), locks = join(into, 'lith-tier0/v3/locks');
    mkdirSync(locks, { recursive: true });
    for (const closed of [into, join(into, 'lith-tier0'), locks]) chmodSync(closed, closed === locks ? 0o500 : 0o700);
    const result = await build(dir, 'eleven', into);
    chmodSync(locks, 0o700);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(compiled([result]), 1);
  });

  test('a library that was cut is not loaded: the program is built again', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = join(root, 'greet-app');
    const made = libraries();
    for (const file of made) truncateSync(file, statSync(file).size >> 1);
    const result = await build(dir, 'three');
    assert.equal(result.status, 0, result.stderr);
    await prints(dir, 'three');
    assert.ok(libraries().some(file => basename(file) === digest(file) + '.so'), 'a whole library is in the cache again');
  });

  test('a library with one byte changed is not loaded either', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = join(root, 'greet-app');
    const whole = libraries().filter(file => basename(file) === digest(file) + '.so');
    for (const file of whole) {
      const bytes = readFileSync(file);
      bytes[bytes.length >> 1] ^= 1;
      writeFileSync(file, bytes);
    }
    const result = await build(dir, 'four');
    assert.equal(result.status, 0, result.stderr);
    await prints(dir, 'four');
    for (const file of libraries()) assert.equal(basename(file), digest(file) + '.so', 'the changed file was replaced');
  });

  const namespaces = () => {
    if (process.platform !== 'linux') return 'Linux only: the mount is made with unshare';
    try { execFileSync('unshare', ['-r', '-m', 'mount', '-t', 'tmpfs', '-o', 'noexec', 'none', '/mnt'], { stdio: 'ignore' }); return false; }
    catch { return 'NOT RUN: a user cannot mount a noexec file system here (unshare -r -m)'; }
  };

  test('a cache mounted noexec is read through a private copy; if nothing can run, the message names --cache-dir', { timeout: COLD_START_MS * 2, skip: namespaces() }, async () => {
    const dir = join(root, 'greet-app'), mounted = join(root, 'noexec');
    mkdirSync(mounted);
    cpSync(cache, join(root, 'cache-copy'), { recursive: true });
    const script = `set -e
mount -t tmpfs -o noexec none "$1"
cp -a "$2" "$1/cache"
mkdir "$1/tmp"
"$3" build "$4/main.ts" --jobs 2 --cache-dir "$1/cache" -o "$4/five"
if TMPDIR="$1/tmp" "$3" build "$4/main.ts" --jobs 2 --cache-dir "$1/cache" -o "$4/six" 2>"$4/refused"; then exit 9; fi
`;
    const result = await run('unshare', ['-r', '-m', 'sh', '-c', script, 'sh', mounted, join(root, 'cache-copy'), nativeLith(), dir],
      { ...process.env, LITH_LIBLITH_A: archive ??= factoryArchive() });
    assert.equal(result.status, 0, result.stderr);
    await prints(dir, 'five');
    assert.match(readFileSync(join(dir, 'refused'), 'utf8'), /noexec cannot hold it: give --cache-dir/);
  });

  test('what a macro throws unwinds through frames of its library to a catch there', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('catching-app', `function deep(n: number): never { throw new Error("expan" + "ded" + n); }
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  let text = "";
  try { [0].forEach(n => deep(n)); } catch (error) { if (error instanceof Error) text = error.message.slice(0, -1); }
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), text));
}`);
    const result = await build(dir, 'caught');
    assert.equal(result.status, 0, result.stderr);
    await prints(dir, 'caught');
  });

  test('a macro program whose worker does not start ends the build with an error', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('unstarted-app', `${GREET}\nthrow new Error("the macro file does not start");`);
    for (const how of ['cold', 'warm']) {
      const result = await build(dir, 'never');
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, new RegExp(`macro timing \\(${how}\\)`));
      assert.match(result.stderr, /the macro file does not start/);
    }
  });

  test('what a macro throws is reported with its message', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('throwing-app', `function deep(n: number): never { throw new Error("the macro gave up at " + n); }
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(_ctx: TirMacroContext): void { [7].forEach(n => deep(n)); }`);
    for (let i = 0; i < 2; i++) {
      const result = await build(dir, 'never');
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /the macro gave up at 7/);
    }
  });

  test('what the file of a macro throws when it is loaded is reported', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('loading-app', `import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk";
function table(n: number): string { throw new Error("no table " + n); }
const text = table(7);
export const greeting = defineMacro<() => string>(ctx => { ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), text)); });`);
    const result = await build(dir, 'never');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /^lith: a macro left an error uncaught: Error: no table 7$/m);
  });

  test('what a macro throws after its answer is reported once', { timeout: COLD_START_MS * 2 }, async () => {
    const dir = app('late-app', `import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk";
function late(n: number): never { throw new Error("too late " + n); }
export const greeting = defineMacro<() => string>(ctx => {
  queueMicrotask(() => { late(7); });
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), "expanded"));
});`);
    const result = await build(dir, 'late');
    assert.deepEqual(result.stderr.match(/.*too late 7/g), ['a macro left an error uncaught: Error: too late 7']);
  });
});

// A SIGTERM to `lith watch` before it has a program to run: whatever the first build is doing, the watch ends at once and
// takes the tools of the build with it.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LiveWork } from '../../host-node/src/live-work.ts';
import { closedWithin, groupMembers, stopGroup, STOP_GRACE_MS } from './support/process-group.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { COLD_START_MS, spawnWatch, waitForMatch, watchCache, watchDir } from './support/watch-process.mjs';

// The linker ignores SIGTERM and never ends, and so does the program it started, as clang starts lld.
test("a SIGTERM while the first build links ends lith watch and the linker", { timeout: COLD_START_MS + 60000, skip: process.platform === 'win32' }, async (t) => {
  const dir = watchDir(t, 'lith-watch-link-');
  const main = join(dir, 'main.ts'), started = join(dir, 'linking'), home = join(dir, 'home'), temp = join(dir, 'temp');
  const prefix = join(nativeLith(), '../..');
  for (const made of [home, join(home, 'bin'), temp]) mkdirSync(made);
  symlinkSync(join(prefix, 'lib'), join(home, 'lib'));
  for (const tool of readdirSync(join(prefix, 'bin'))) if (tool !== 'clang') symlinkSync(join(prefix, 'bin', tool), join(home, 'bin', tool));
  writeFileSync(join(home, 'bin/clang'), `#!/bin/sh\ntrap '' TERM INT\nsleep 600 &\necho $$ > ${started}.tmp\nmv ${started}.tmp ${started}\nwait\nsleep 600\n`);
  chmodSync(join(home, 'bin/clang'), 0o755);
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  await using w = spawnWatch(main, watchCache(), [], { env: { LITH_HOME: home, LITH_LLVM: undefined, TMPDIR: temp } });
  const deadline = performance.now() + COLD_START_MS;
  while (!existsSync(started)) {
    assert.ok(performance.now() < deadline && w.child.exitCode === null, w.getStderr());
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const linker = Number(readFileSync(started, 'utf8'));
  t.after(() => { for (const line of groupMembers(linker)) try { process.kill(parseInt(line), 'SIGKILL'); } catch { /* ended */ } });
  assert.match(w.getStderr(), /^\[hot-build\] .*main\.ts$/m, 'the first build says that it runs');
  await waitForMatch(w.getStderr, /^\[hot-build\] linking \(\d+ s\)$/m);
  process.kill(w.child.pid, 'SIGTERM');
  assert.ok(await closedWithin(w.child, STOP_GRACE_MS), 'lith watch waited for the linker');
  assert.equal(w.child.exitCode, 143, w.getStderr());
  assert.deepEqual([...groupMembers(w.child.pid), ...groupMembers(linker)], [], 'the linker outlived lith watch');
  assert.deepEqual(readdirSync(temp).filter(name => name.startsWith('lith-')), []);
  assert.doesNotMatch(w.getStderr(), /lith: /, 'the linker that was stopped is no failure');
});

test('an interrupted driver gives its programs and tools less than two seconds, and a stopped tool reports nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const handlers = new Map(), log = [];
  const live = new LiveWork({ onSignal: (signal, handler) => handlers.set(signal, handler), signalNumber: () => 15, exit: code => log.push(`exit ${code}`), removeDir: () => {} });
  const child = (name, endsOn = 'SIGKILL') => {
    let end;
    const exited = new Promise(resolve => { end = resolve; });
    return { exited, kill: signal => { log.push(`${name} ${signal}`); if (signal === endsOn) end(signal === 'SIGTERM' ? 143 : 137); } };
  };
  live.track(child('program'), true);
  let reported = false;
  // One wrapper exits and closes both pipes before its helper. Another helper holds the pipes even after escalation.
  for (const tool of [child('tool'), child('wrapper', 'SIGTERM'), child('pipes', null)]) {
    void live.tool(tool, tool.exited).then(() => { reported = true; });
  }
  handlers.get('SIGTERM')();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log, ['program SIGTERM', 'tool SIGTERM', 'wrapper SIGTERM', 'pipes SIGTERM']);
  t.mock.timers.tick(1999);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log.slice(4), ['program SIGKILL', 'tool SIGKILL', 'wrapper SIGKILL', 'pipes SIGKILL', 'exit 143']);
  assert.equal(reported, false);
});

test('a lith test that is interrupted leaves no directory behind in the project', { timeout: COLD_START_MS + 60000, skip: process.platform === 'win32' }, async (t) => {
  const dir = watchDir(t, 'lith-suite-stop-'), temp = join(dir, 'temp');
  mkdirSync(temp);
  writeFileSync(join(dir, 'a.test.ts'), 'export {};\n');
  const child = spawn(nativeLith(), ['test', '--jobs', '2'],
    { cwd: dir, env: { ...process.env, LITH_CACHE_DIR: join(dir, 'cache'), TMPDIR: temp }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
  t.after(() => stopGroup(child));
  const left = () => [...readdirSync(dir), ...readdirSync(temp)].filter(name => /^\.?lith-suite-/.test(name));
  const deadline = performance.now() + COLD_START_MS;
  while (left().length < 2) {
    assert.ok(performance.now() < deadline && child.exitCode === null, 'the suite never started: ' + output);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  process.kill(child.pid, 'SIGINT');
  assert.ok(await closedWithin(child, STOP_GRACE_MS));
  assert.deepEqual(left(), []);
});

// The compiler keeps its main thread busy for seconds. A file that never ends holds it for certain: a FIFO that nobody writes to.
test('a SIGTERM is answered while the main thread of lith is held', { timeout: COLD_START_MS + 60000, skip: process.platform === 'win32' }, async (t) => {
  const dir = watchDir(t, 'lith-watch-held-'), main = join(dir, 'main.ts'), pipe = join(dir, 'pipe'), temp = join(dir, 'temp');
  mkdirSync(temp);
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  await using w = spawnWatch(main, watchCache(), [], { env: { TMPDIR: temp } });
  await waitForMatch(w.getStderr, /\[hot-ready\]/, COLD_START_MS);
  execFileSync('mkfifo', [pipe]);
  renameSync(pipe, main);
  let writer;
  t.after(() => { if (writer !== undefined) closeSync(writer); });
  for (const deadline = performance.now() + 30000; writer === undefined; await new Promise(resolve => setTimeout(resolve, 20))) {
    assert.ok(performance.now() < deadline && w.child.exitCode === null, 'the edit was not read: ' + w.getStderr());
    // Opens only once somebody reads
    try { writer = openSync(main, constants.O_WRONLY | constants.O_NONBLOCK); } catch (e) { if (e.code !== 'ENXIO') throw e; }
  }
  process.kill(w.child.pid, 'SIGTERM');
  assert.ok(await closedWithin(w.child, STOP_GRACE_MS), 'it waited for the main thread');
  assert.equal(w.child.exitCode, 143, w.getStderr());
  assert.deepEqual(readdirSync(temp).filter(name => name.startsWith('lith-')), []);
});

// LLVM works on other threads when lith ends, and its exit handlers take apart what they use: lith then crashed in one of five stops
test('lith ends without the exit handlers of the libraries it has loaded', { timeout: COLD_START_MS + 60000, skip: process.platform !== 'linux' && 'Linux only: preloads an ELF library' }, async (t) => {
  const dir = watchDir(t, 'lith-exit-'), code = join(dir, 'mark.c'), library = join(dir, 'mark.so'), marks = join(dir, 'marks');
  mkdirSync(marks);
  writeFileSync(code, `int getpid(void), creat(const char *, unsigned), snprintf(char *, unsigned long, const char *, ...);
static void mark(const char *when) { char path[4096]; snprintf(path, sizeof path, "${marks}/%s-%d", when, getpid()); creat(path, 0600); }
__attribute__((constructor)) static void loaded(void) { mark("loaded"); }
__attribute__((destructor)) static void ended(void) { mark("ended"); }
`);
  execFileSync(join(nativeLith(), '../clang'), ['-shared', '-fPIC', '-nostdlib', '-o', library, code]);
  const env = { ...process.env, LD_PRELOAD: library }, marksOf = pid => readdirSync(marks).filter(name => name.endsWith('-' + pid));
  const main = join(dir, 'main.ts');
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  const usual = spawn(nativeLith(), ['build', main, '-o', join(dir, 'program'), '--jobs', '2', '--cache-dir', watchCache()], { env, stdio: 'ignore', detached: true });
  t.after(() => stopGroup(usual));
  assert.ok(await closedWithin(usual, COLD_START_MS));
  assert.deepEqual([usual.exitCode, marksOf(usual.pid)], [0, ['loaded-' + usual.pid]]);
  await using w = spawnWatch(main, watchCache(), [], { env });
  await waitForMatch(w.getStderr, /\[hot-ready\]/, COLD_START_MS);
  process.kill(w.child.pid, 'SIGTERM');
  assert.ok(await closedWithin(w.child, STOP_GRACE_MS));
  assert.deepEqual([w.child.exitCode, marksOf(w.child.pid)], [143, ['loaded-' + w.child.pid]]);
});

// How long the program lives is what the signals decide; how long lith then takes to clean up is up to the machine.
test('a second signal ends the time that the first one gives a program', { timeout: COLD_START_MS + 60000, skip: process.platform === 'win32' }, async (t) => {
  const dir = watchDir(t, 'lith-second-'), main = join(dir, 'main.ts');
  writeFileSync(main, 'import { onSignal, pid } from "lith:process";\nonSignal("SIGTERM", () => { console.log("not yet"); });\nconsole.log("runs " + pid);\nsetInterval(() => { console.log("alive"); }, 20);\n');
  const stop = async signals => {
    await using w = spawnWatch(main, watchCache());
    const program = Number((await waitForMatch(() => w.getStdout() + w.getStderr(), /runs (\d+)/, COLD_START_MS)).match(/runs (\d+)/)[1]);
    await waitForMatch(w.getStderr, /\[hot-ready\]/);
    let seen;
    w.child.stdout.on('data', () => { seen = performance.now(); });
    const start = performance.now();
    process.kill(w.child.pid, 'SIGTERM');
    await waitForMatch(() => w.getStdout() + w.getStderr(), /not yet/);
    for (let i = 1; i < signals; i++) process.kill(w.child.pid, 'SIGTERM');
    assert.ok(await closedWithin(w.child, STOP_GRACE_MS));
    assert.equal(w.child.exitCode, 143);
    assert.throws(() => process.kill(program, 0), { code: 'ESRCH' });
    return seen - start;
  };
  const one = await stop(1), two = await stop(2);
  assert.ok(one >= 1200, `one signal: the program had ${one.toFixed(0)} ms`);
  assert.ok(two < 1000, `two signals: the program had ${two.toFixed(0)} ms`);
});

test('lith writes out everything before it ends, also into a pipe that is full and read slowly', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-output-'), main = join(dir, 'main.ts'), count = 6000;
  writeFileSync(main, Array.from({ length: count }, (_, i) => `export const wrong_${i}: string = ${i};\n`).join(''));
  const child = spawn(nativeLith(), ['check', main, '--cache-dir', watchCache()], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  t.after(() => stopGroup(child));
  let text = '';
  child.stdout.resume();
  child.stderr.setEncoding('utf8');
  // The pipe is full long before anybody reads, and then it is emptied in small steps
  await new Promise(resolve => setTimeout(resolve, 8000));
  for await (const part of child.stderr) { text += part; await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.ok(await closedWithin(child, STOP_GRACE_MS));
  assert.equal(child.exitCode, 1);
  assert.equal(text.match(/error TS2322/g).length, count);
  assert.match(text, new RegExp(`lith: compilation failed \\(${count} diagnostics\\)\\n$`));
});

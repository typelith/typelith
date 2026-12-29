// A SIGTERM to `lith watch` before it has a program to run: whatever the first build is doing, the watch ends at once and
// takes the tools of the build with it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { LiveWork } from '../src/driver/watch/live-work.ts';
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

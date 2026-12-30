// `lith watch --run`: signals, failures, restarts, replaced directories.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { closedWithin, groupEmptyWithin, STOP_GRACE_MS } from './support/process-group.mjs';
import { COLD_START_MS, LITH, spawnWatch, waitForMatch, watchCache, watchDir } from './support/watch-process.mjs';

// A supervisor, an IDE or a harness may signal `lith watch` itself rather than its process group (and a group signal that
// lands while the first build links reaches the program only after it starts). The watch must take its program with it:
// before, the program lived on with the watch's stdout and stderr, so a harness waiting for 'close' hung (for 40 min).
// `lith` forwards the signal through lith:process onSignal (host-native/src/cli-host.ts).
test("a SIGTERM to lith watch alone also stops the program it runs, so no orphan keeps the pipes open", { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-sigterm-');
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-sigterm","type":"module"}');
  writeFileSync(main, 'let n = 0;\nsetInterval(() => { n++; if (n % 10 === 0) console.error("tick=" + n); }, 10);\n');
  await using w = spawnWatch(main, watchCache(), []);
  await waitForMatch(w.getStderr, /tick=10\b/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  process.kill(w.child.pid, 'SIGTERM');
  const closed = await closedWithin(w.child, STOP_GRACE_MS);
  assert.deepEqual(await groupEmptyWithin(w.child.pid, STOP_GRACE_MS), [], 'the program outlived lith watch');
  assert.ok(closed, 'the harness pipes stayed open after lith watch exited');
  assert.equal(w.child.exitCode, 143, w.getStderr());
});

// A program may handle SIGTERM and take for ever over it. Neither a restart nor the end of the watch waits for it.
test("a program that ignores SIGTERM neither blocks a restart nor outlives lith watch", { timeout: COLD_START_MS + 90000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-ignore-');
  const main = join(dir, 'main.ts');
  const program = (step) => 'import { onSignal } from "lith:process";\nonSignal("SIGTERM", () => { console.error("ignored"); });\n' +
    `let n = 0;\nconsole.error("start ${step}");\nsetInterval(() => { n++; if (n % 10 === 0) console.error("tick ${step}"); }, 10);\n`;
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-ignore","type":"module"}');
  writeFileSync(main, program(1));
  await using w = spawnWatch(main, watchCache(), []);
  await waitForMatch(w.getStderr, /tick 1/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(main, program(2));
  await waitForMatch(w.getStderr, /tick 2/);
  assert.match(w.getStderr(), /ignored/);
  process.kill(w.child.pid, 'SIGTERM');
  const closed = await closedWithin(w.child, STOP_GRACE_MS);
  assert.deepEqual(await groupEmptyWithin(w.child.pid, STOP_GRACE_MS), [], 'the program outlived lith watch');
  assert.ok(closed, 'the harness pipes stayed open after lith watch exited');
  assert.equal(w.child.exitCode, 143, w.getStderr());
});

test("a helper that keeps the output of the program holds up neither a restart nor the end of watch --json", { timeout: COLD_START_MS + 90000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-helper-');
  const main = join(dir, 'main.ts');
  const program = step => 'import { spawn } from "lith:process";\n' +
    `const helper = spawn("sleep", ["120"], { stdio: "inherit" });\nconsole.error("start ${step} helper=" + helper.pid);\nsetInterval(() => {}, 1000);\n`;
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-helper","type":"module"}');
  writeFileSync(main, program(1));
  await using w = spawnWatch(main, watchCache(), ['--json']);
  t.after(() => { for (const [, pid] of w.getStderr().matchAll(/helper=(\d+)/g)) try { process.kill(Number(pid), 'SIGKILL'); } catch { /* ended */ } });
  await waitForMatch(w.getStderr, /start 1 helper/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  writeFileSync(main, program(2));
  await waitForMatch(w.getStderr, /start 2 helper/);
  const exited = once(w.child, 'exit');
  process.kill(w.child.pid, 'SIGTERM');
  await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3 * STOP_GRACE_MS).unref())]);
  assert.equal(w.child.exitCode, 143, w.getStderr());
});

test("a save replaces a program that never gets to its event loop", { timeout: COLD_START_MS + 90000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-stuck-');
  const main = join(dir, 'main.ts'), started = join(dir, 'started');
  const program = (step, rest) => 'import { writeFileSync } from "lith:fs";\n' +
    `let n = 0;\nwriteFileSync(${JSON.stringify(started)}, "${step}");\n${rest}\n`;
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-stuck","type":"module"}');
  writeFileSync(main, program(1, 'while (n >= 0) n = (n + 1) % 7;'));
  await using w = spawnWatch(main, watchCache(), []);
  await waitForMatch(() => existsSync(started) ? 'started' : w.getStderr(), /^started$/, COLD_START_MS);
  // Neither a file it does not use nor time alone gives the program up
  writeFileSync(join(dir, 'notes.txt'), '');
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.doesNotMatch(w.getStderr(), /\[hot-restart\]|\[hot-ready\]/);
  writeFileSync(main, program(2, 'setInterval(() => { n++; if (n === 5) console.error("ticking"); }, 10);'));
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  await waitForMatch(w.getStderr, /ticking/);
});

// The hot path itself: the driver that prepares a patch is itself compiled code.
test("watch applies one edit of a number after another", { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-number-');
  const main = join(dir, 'main.ts');
  const edit = (n, file = main) => writeFileSync(file, `let last = "";\nsetInterval(() => { const s = "v=" + ${n}; if (s !== last) { last = s; console.error(s); } }, 20);\n`);
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-number","type":"module"}');
  edit(1);
  await using w = spawnWatch(main, watchCache(), []);
  await waitForMatch(w.getStderr, /v=1/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  edit(2);
  await waitForMatch(w.getStderr, /v=2/);
  edit(3.5);
  await waitForMatch(w.getStderr, /v=3\.5/);
  // An editor that writes beside the file and renames
  edit(4, main + '.tmp');
  renameSync(main + '.tmp', main);
  await waitForMatch(w.getStderr, /v=4/);
  assert.doesNotMatch(w.getStderr(), /\[hot-(restart|rollback|error)\]/);
});

// One session over everything that used to end it: a first build with an error, an uncaught exception in edited code and a
// program killed from outside are reported, and the next save goes on; only a program that ends with 0 ends the watch.
test("watch outlives a failed first build and a program that fails", { timeout: COLD_START_MS + 90000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-fail-');
  const main = join(dir, 'main.ts');
  const edit = body => writeFileSync(main, `import { existsSync } from "lith:fs";\nimport { exit, pid } from "lith:process";\nlet last = "";\nfunction show(s: string): void { if (s !== last) { last = s; console.error(s); } }\nsetInterval(() => { ${body} }, 10);\n`);
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-fail","type":"module"}');
  edit('show("pid=" + pid + " a"; if (pid < 0) exit(0);');
  await using w = spawnWatch(main, watchCache(), []);
  await waitForMatch(w.getStderr, /error TS1005/, COLD_START_MS);
  edit('show("pid=" + pid + " a"); if (pid < 0) exit(0);');
  await waitForMatch(w.getStderr, /pid=\d+ a/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  // It fails once the driver has taken it as running: one that ends sooner is a failed start (startup_exit)
  const go = join(dir, 'go');
  // By time, not by number: whether the save before this one also got a revision depends on when its events arrived
  const saved = Date.now();
  edit(`if (existsSync(${JSON.stringify(go)})) throw new Error("edited badly"); if (pid < 0) exit(0);`);
  await waitForMatch(() => [...w.getStderr().matchAll(/^\[hot-revision\] (.+)\n/gm)].map(m => JSON.parse(m[1])).filter(r => r.received >= saved).map(r => r.decision).join(), /apply|restart/, COLD_START_MS);
  writeFileSync(go, '');
  await waitForMatch(w.getStderr, /Uncaught Error: edited badly/);
  await waitForMatch(w.getStderr, /\[hot-error\] the program exited with code 1;[^]*"code":"runtime_exit"/);
  edit('show("pid=" + pid + " b"); if (pid < 0) exit(0);');
  const log = await waitForMatch(w.getStderr, /pid=\d+ b[^]*"code":"no_channel"|"code":"no_channel"[^]*pid=\d+ b/);
  process.kill(Number(log.match(/pid=(\d+) b/)[1]), 'SIGKILL');
  await waitForMatch(w.getStderr, /the program exited with code 137;/);
  edit('exit(0);');
  assert.ok(await closedWithin(w.child, 30000), w.getStderr());
  assert.equal(w.child.exitCode, 0, w.getStderr());
});

test("watch follows a source directory that is replaced and one that is created again", { timeout: COLD_START_MS + 120000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-swap-');
  const main = join(dir, 'app/main.ts');
  const put = (to, n) => { mkdirSync(join(dir, to), { recursive: true }); writeFileSync(join(dir, to, 'value.ts'), `export function value(): string { return "value ${n};"; }\n`); };
  mkdirSync(join(dir, 'app'));
  writeFileSync(join(dir, 'app/package.json'), '{"name":"watch-swap","type":"module"}');
  writeFileSync(main, 'import { value } from "../shared/value.js";\nlet last = "";\nsetInterval(() => { const v = value(); if (v !== last) { last = v; console.error(v); } }, 10);\n');
  put('shared', 'one');
  await using w = spawnWatch(main, watchCache(), []);
  await waitForMatch(w.getStderr, /value one;/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  put('next', 'two');
  renameSync(join(dir, 'shared'), join(dir, 'old'));
  renameSync(join(dir, 'next'), join(dir, 'shared'));
  await waitForMatch(w.getStderr, /value two;/);
  put('shared', 'three');
  await waitForMatch(w.getStderr, /value three;/);
  rmSync(join(dir, 'shared'), { recursive: true });
  await waitForMatch(w.getStderr, /"decision":"error","code":"compile"/);
  put('shared', 'four');
  await waitForMatch(w.getStderr, /value four;/);
  put('shared', 'five');
  await waitForMatch(w.getStderr, /value five;/);
});

test("restarts on first Intl use and a changed FFI signature", { timeout: COLD_START_MS * 2 + 60000 }, async t => {
  const dir = watchDir(t, "watch-requirements-");
  const main = join(dir, "main.ts");
  writeFileSync(join(dir, "package.json"), '{"name":"watch-requirements","type":"module"}');
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: join(LITH, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] }, files: ["main.ts"] }));
  const libc = process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6";
  const edit = (intl, wide) => writeFileSync(main, [
    'import { dlopen } from "lith:ffi";',
    'const lib = dlopen("' + (wide && process.platform === "linux" ? "libm.so.6" : libc) + '", { ' + (wide ? 'fabs: { arguments: ["double"], return: "double" }' : 'abs: { arguments: ["int32"], return: "int32" }') + ' });',
    'const value = lib.functions.' + (wide ? 'fabs(-3.5)' : 'abs(-3)') + ';',
    'console.error("started=" + ' + (intl ? 'new Intl.NumberFormat("en").format(value)' : 'value') + ');',
    'setInterval(() => {}, 50);',
  ].join("\n"));
  edit(false, false);
  await using w = spawnWatch(main, watchCache(), []);
  await waitForMatch(w.getStderr, /\[hot-ready\]/, COLD_START_MS);
  edit(true, false);
  await waitForMatch(w.getStderr, /\[hot-restart\] Intl data changed[\s\S]*\[hot-ready\]/, COLD_START_MS);
  edit(true, true);
  await waitForMatch(w.getStderr, /\[hot-restart\] FFI surface changed[\s\S]*started=3\.5/, COLD_START_MS);
});

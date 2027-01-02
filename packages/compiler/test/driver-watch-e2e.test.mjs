// `lith watch --run`: the session around the edits. Exit codes, errors of the compiler, saves that arrive while a round runs,
// missing files, settings.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/driver/cli.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { factoryArchive } from './support/factory-archive.mjs';
import { stopGroup } from './support/process-group.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { COLD_START_MS, LITH, spawnWatch, waitForMatch, watchCache, watchDir } from './support/watch-process.mjs';

// The whole test may be one cold build and a program that exits at once, so it gets the cold-start budget the
// other cold builds got (it timed out at 60 s in a run on a loaded machine). The test's signal ends the wait when it times out,
// so the watch is stopped then instead of running on behind the next tests.
test('short-lived CLI under lith watch --run is reported with its exit code, and ends the watch only with 0 (no EOF error)', { timeout: COLD_START_MS + 30000 }, async (t) => {
  factoryArchive();
  const dir = watchDir(t, 'lith-watch-short-');
  writeFileSync(join(dir, 'package.json'), '{"name":"short-cli","type":"module"}');
  const src = join(dir, 'main.ts');
  const source = code => 'import { env, exit } from "lith:process";\nif (env["LITH_DEV_KEY"] !== undefined || env["LITH_DEV_ENDPOINT"] !== undefined || env["LITH_DEV_HOT"] !== undefined) exit(9);\nconsole.log("short-cli-done");\nexit(' + code + ');\n';
  writeFileSync(src, source(7));
  await using w = spawnWatch(src, watchCache());
  await waitForMatch(w.getStderr, /the program exited with code 7;[^]*"code":"runtime_exit"/, COLD_START_MS);
  writeFileSync(src, source(0));
  const [code] = await once(w.child, 'close', { signal: t.signal });
  assert.equal(code, 0, w.getStderr());
  assert.match(w.getStdout(), /short-cli-done/);
  assert.doesNotMatch(w.getStderr(), /hot executor closed the channel|EOF/i);
});

test('watch reports an error of the compiler itself and compiles the next save with a new session', { timeout: 150000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-ice-');
  const main = join(dir, 'main.ts');
  const source = n => `let last = 0;\nsetInterval(() => { const n = ${n}; if (n !== last) { last = n; console.error("n=" + n); } }, 10);\n`;
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  const events = [];
  let log = '', broken = false, sessions = 0;
  host.stderr = text => { log += text; };
  host.watchSupport.report = event => events.push([event.decision, event.code]);
  const { openChecker } = host;
  host.openChecker = (...how) => {
    const checker = openChecker(...how), { request } = checker;
    sessions++;
    checker.request = (...args) => {
      if (!broken) return request.apply(checker, args);
      broken = false;
      return Promise.reject(new Error('the checker went away'));
    };
    return checker;
  };
  host.watchSupport.changes = () => ({
    close() {},
    enqueue() {},
    update() {},
    async *[Symbol.asyncIterator]() {
      broken = true;
      writeFileSync(main, source(2));
      yield { path: main, kind: 'update' };
      writeFileSync(main, source(3));
      yield { path: main, kind: 'update' };
    },
  });
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-ice","type":"module"}');
  writeFileSync(main, source(1));
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '2', '--cache-dir', watchCache()]), 0, log);
  assert.deepEqual(events, [['error', 'compiler_failed'], ['apply', 'HOT_APPLIED']], log);
  assert.match(log, /\[hot-error\] the checker went away/);
  assert.equal(sessions, 2);
});

test('watch keeps the live image when an in-place save finishes during restart preparation', { timeout: 150000 }, async (t) => {
  const dir = realpathSync(watchDir(t, 'lith-watch-save-')); // the changes below are made up, with the paths that a watcher reports
  const main = join(dir, 'main.ts');
  const old = join(dir, 'old');
  mkdirSync(old);
  const helper = join(old, 'tick.ts');
  writeFileSync(helper, 'export function tick() { return 1; }');
  const source = () => `import { tick } from "./old/tick.js";
setInterval(() => { if (tick() < 0) console.log("negative"); }, 50);`;
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1' });
  const revisions = [];
  let log = '';
  const { makeTempDir } = host, left = [];
  let work;
  host.makeTempDir = prefix => { const made = makeTempDir.call(host, prefix); if (prefix === 'lith-watch-') work = made; return made; };
  host.stderr = text => {
    log += text;
    if (text.startsWith('hot phase preflight:')) writeFileSync(main, source());
  };
  let subscriptions = [];
  host.watchSupport.report = event => {
    revisions.push(event.decision);
    if (event.decision === 'apply') left.push(...readdirSync(work).filter(name => name.startsWith('patch-')));
  };
  host.watchSupport.changes = () => ({
    close() {},
    enqueue() {},
    update(dirs) { subscriptions = dirs; },
    async *[Symbol.asyncIterator]() {
      // The new file wakes watch while the entry is truncated. Its own
      // notification follows the snapshot, just as on a split save.
      const added = join(dir, 'added.ts');
      writeFileSync(added, 'export const x = 1;');
      writeFileSync(main, '');
      yield { path: added, kind: 'update' };
      assert.ok(subscriptions.includes(old), subscriptions.join(','));
      writeFileSync(helper, 'export function tick() { return 2; }');
      yield { path: helper, kind: 'update' };
    },
  });
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-save","type":"module"}');
  writeFileSync(main, source(1));
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '2', '--cache-dir', watchCache()]), 0, log);
  assert.deepEqual(revisions, ['superseded', 'apply'], log);
  assert.deepEqual(left, [], 'an applied edit leaves its patch directory behind');
  assert.doesNotMatch(log, /\[hot-restart\]/);
  assert.equal(log.match(/\[hot-ready\]/g)?.length, 1);
});

test('lith check beside watch answers for an edit saved while a round was running, and after a config error', { timeout: 150000 }, async (t) => {
  const dir = realpathSync(watchDir(t, 'lith-watch-check-'));
  const main = join(dir, 'main.ts');
  const source = (value, text = 'n') => `const n: number = ${value};\nsetInterval(() => { if (n < 0) console.log(${text}); }, 50);\n`;
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-check","type":"module"}');
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: join(LITH, 'packages/tsconfig/tsconfig.json'), files: ['main.ts'] }));
  writeFileSync(main, source('1'));
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  const client = createNodeCliHost();
  let log = '', errors = '', ready = false, edited = false, answer, changes, reported;
  client.cwd = () => dir;
  client.stderr = text => { errors += text; };
  client.openChecker = () => { throw new Error('the dev session did not answer'); };
  const check = async () => {
    errors = '';
    return { code: await runCli(client, ['check', main]), errors };
  };
  const checks = async () => {
    const typeError = await check();
    const failed = new Promise(resolve => { reported = resolve; });
    writeFileSync(main, source('3'));
    writeFileSync(join(dir, 'tsconfig.json'), '{ "extends": "./missing.json" }');
    await failed;
    return [typeError, await check()];
  };
  const { changes: watch } = host.watchSupport;
  host.watchSupport.changes = dirs => {
    changes = watch(dirs);
    const { update } = changes;
    changes.update = next => {
      update(next);
      if (!edited || answer !== undefined) return;
      // The round for the first edit has read its sources, and builds the new image next
      writeFileSync(main, source('"x"'));
      answer = checks().finally(() => changes.close());
    };
    return changes;
  };
  host.watchSupport.report = event => { if (event.files.some(f => f.endsWith('tsconfig.json'))) reported?.(); };
  host.stderr = text => {
    log += text;
    if (text === '[hot-ready]\n' && !ready) {
      ready = true;
      // Intl data needs a restart: its image build is long enough for the check to arrive in it
      setTimeout(() => {
        edited = true;
        writeFileSync(main, source('2', 'new Intl.NumberFormat("en").format(n)'));
      }, 100);
    }
  };
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '2', '--cache-dir', watchCache()]), 0, log);
  const [typeError, configError] = await answer;
  assert.equal(typeError.code, 1, 'an answer for the older sources\n' + typeError.errors + log);
  assert.match(typeError.errors, /TS2322/);
  assert.equal(configError.code, 1, configError.errors + log);
  assert.match(configError.errors, /missing\.json/);
});

test('lith check beside watch keeps the answer about the sources when the program has exited', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = realpathSync(watchDir(t, 'lith-watch-check-exit-'));
  const main = join(dir, 'main.ts');
  const source = value => `import { existsSync, rmSync } from "lith:fs";\nimport { exit } from "lith:process";\nconst n: number = ${value};
setInterval(() => { if (existsSync("stop")) { rmSync("stop"); exit(1); } }, 20);\nconsole.log("up", n);\n`;
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-check-exit","type":"module"}');
  writeFileSync(main, source('1'));
  const env = { ...process.env, LITH_LIBLITH_A: factoryArchive() };
  const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', watchCache()],
    { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { log += b; });
  await using _watch = { [Symbol.asyncDispose]: () => stopGroup(child) };
  const exits = () => log.split('exited with code 1').length - 1;
  const exit = async () => {
    const before = exits();
    writeFileSync(join(dir, 'stop'), '');
    await waitForMatch(() => String(exits() > before), /true/);
  };
  const check = async (local = false, says = /TS2322/) => {
    let errors = '';
    const client = createNodeCliHost({ ...env, LITH_CACHE_DIR: watchCache() });
    client.cwd = () => dir;
    client.stderr = text => { errors += text; };
    if (!local) client.openChecker = () => { throw new Error('the dev session did not answer'); };
    return [await runCli(client, ['check', main]), says.test(errors)];
  };
  await waitForMatch(() => log, /up 1[^]*hot-ready|hot-ready[^]*up 1/, COLD_START_MS);
  writeFileSync(main, source('"x"'));
  await waitForMatch(() => log, /TS2322/);
  assert.deepEqual(await check(), [1, true], 'while the older program runs');
  await exit();
  assert.deepEqual(await check(), [1, true], 'after it exited');
  // and a program that only fails at run time has types that are fine
  writeFileSync(main, source('2'));
  await waitForMatch(() => log, /up 2/);
  await exit();
  assert.deepEqual(await check(), [0, false]);
  // A change to a build requirement alone reaches the next round.
  const withPermission = p => JSON.stringify({ name: "watch-check-exit", type: "module", lith: { android: { ".": { permissions: [p] } } } });
  writeFileSync(main, source(3));
  writeFileSync(join(dir, "package.json"), withPermission("first"));
  await waitForMatch(() => log, /up 3/);
  const start = log.length;
  writeFileSync(join(dir, "package.json"), withPermission("second"));
  await waitForMatch(() => log.slice(start), /up 3/);
  assert.deepEqual(await check(), [0, false]);
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-check-exit","type":"module","lith":{"toolchain":"0.0.0-none"}}');
  assert.deepEqual(await check(false, /the dev session did not answer/), [1, true]);
});

for (const code of [0, 3]) {
  test(`a program that exits with ${code} while an edit is applied is not started again by that edit`, { timeout: COLD_START_MS + 60000 }, async (t) => {
    const dir = watchDir(t, 'lith-watch-exit-commit-');
    const main = join(dir, 'main.ts');
    const source = n => `import { existsSync, rmSync } from "lith:fs";\nimport { exit } from "lith:process";\nconsole.log("started");
function note() { if (${n} < 0) console.log("negative"); }\nsetInterval(note, 20);
setInterval(() => { if (!existsSync(${JSON.stringify(join(dir, 'busy'))})) return; rmSync(${JSON.stringify(join(dir, 'busy'))}); console.log("busy");
  while (!existsSync(${JSON.stringify(join(dir, 'leave'))})) {} rmSync(${JSON.stringify(join(dir, 'leave'))}); exit(${code}); }, 20);\n`;
    writeFileSync(main, source(1));
    const env = { ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1' };
    const child = spawn(nativeLith(), ['watch', '--run', main, '--jobs', '2', '--cache-dir', watchCache()], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let out = '', err = '';
    child.stdout.on('data', b => { out += b; });
    child.stderr.on('data', b => { err += b; });
    const closed = once(child, 'close', { signal: t.signal });
    await using _watch = { [Symbol.asyncDispose]: () => stopGroup(child) };
    await waitForMatch(() => err, /hot-ready/, COLD_START_MS);
    writeFileSync(join(dir, 'busy'), '');
    await waitForMatch(() => out, /busy/);
    writeFileSync(main, source(2));
    await waitForMatch(() => err, /hot phase transfer:/);
    writeFileSync(join(dir, 'leave'), '');
    if (code === 0) assert.equal((await closed)[0], 0, err);
    else {
      await waitForMatch(() => err, /exited with code 3; the next save starts it again/);
      await new Promise(resolve => setTimeout(resolve, 500));
      assert.equal(out.match(/started/g).length, 1, err);
      writeFileSync(main, source(3));
      await waitForMatch(() => out, /started[^]*started/);
    }
    assert.equal(out.match(/started/g).length, code === 0 ? 1 : 2, err);
  });
}

test('DR-12, a reload that comes with the exit of the program is not lost, and events add no subscriptions to it', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-exit-reload-');
  const main = join(dir, 'main.ts');
  const stop = join(dir, 'stop');
  writeFileSync(main, `import { existsSync, rmSync } from "lith:fs";\nimport { exit } from "lith:process";\nsetInterval(() => { if (existsSync(${JSON.stringify(stop)})) { rmSync(${JSON.stringify(stop)}); exit(1); } }, 20);\n`);
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  let changes, log = '', starts = 0, subscribed = 0;
  host.stderr = text => { log += text; };
  const { changes: watch, start } = host.watchSupport;
  host.watchSupport.changes = dirs => changes = watch(dirs);
  host.watchSupport.start = (...args) => {
    starts++;
    const program = start(...args);
    const reload = starts === 1;
    const exited = program.exited.then(async code => {
      // Some microtasks after the loop has heard of the exit, and before the timer it waits for then
      if (reload) void (async () => { for (let i = 0; i < 6; i++) await null; changes.enqueue({ path: main, kind: 'update', reload: 'hard' }); })();
      return code;
    });
    return Object.assign(Object.create(program), { exited: { then: (...f) => { subscribed++; return exited.then(...f); } } });
  };
  const run = runCli(host, ['watch', '--run', main, '--jobs', '2', '--cache-dir', watchCache()]);
  await waitForMatch(() => log, /hot-ready/, COLD_START_MS);
  await new Promise(resolve => setTimeout(resolve, 100));
  const before = subscribed;
  for (let i = 0; i < 20; i++) {
    changes.enqueue({ path: join(dir, 'notes.txt'), kind: 'update' });
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const added = subscribed - before;
  writeFileSync(stop, '');
  try { await waitForMatch(() => log, /hot-ready[^]*exited with code 1[^]*hot-ready/); }
  finally { changes.close(); await run; }
  assert.equal(starts, 2);
  assert.equal(added, 0);
});

test('only the files of the running image stay, its debug bundle included', { timeout: COLD_START_MS + 90000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-images-');
  const main = join(dir, 'main.ts');
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  let changes, log = '', work;
  host.stderr = text => { log += text; };
  const { changes: watch } = host.watchSupport, { makeTempDir, runTool } = host;
  host.watchSupport.changes = dirs => changes = watch(dirs);
  host.makeTempDir = prefix => { const made = makeTempDir.call(host, prefix); if (prefix === 'lith-watch-') work = made; return made; };
  // As dsymutil does on macOS: a bundle beside each program
  host.runTool = async (cmd, args) => {
    const r = await runTool.call(host, cmd, args), out = args[args.indexOf('-o') + 1];
    if (/prog-\d+$/.test(out ?? '')) mkdirSync(out + '.dSYM');
    return r;
  };
  const done = runCli(host, ['watch', '--run', main, '--jobs', '2', '--cache-dir', watchCache()]);
  const images = () => readdirSync(work, { recursive: true }).filter(f => /prog-\d+(\.dSYM)?$/.test(f) && !/\.dSYM[\\/]/.test(f)).map(f => f.replace(/^.*\//, '')).sort();
  try {
    await waitForMatch(() => log, /hot-ready/, COLD_START_MS);
    assert.deepEqual(images(), ['prog-0', 'prog-0.dSYM']);
    for (let i = 1; i <= 3; i++) {
      changes.enqueue({ path: main, kind: 'update', reload: 'hard' });
      await waitForMatch(() => log, new RegExp(`(hot-ready[^]*){${i + 1}}`));
      assert.deepEqual(images(), [`prog-${i}`, `prog-${i}.dSYM`]);
    }
  } finally { changes.close(); await done; }
});

test('a package.json that comes nearer to the entry is noticed: watch says to start again, check --watch checks again', { timeout: 2 * COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-nearer-');
  const main = join(dir, 'src/main.ts'), nearer = join(dir, 'src/package.json');
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), '{"name":"nearer","type":"module"}');
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  for (const [args, first, then] of [[['watch', '--run', main], /hot-ready/, /\[hot-notice\][^\n]*src/], [['check', main, '--watch', '--json'], /"command":"check"/, /"command":"check"[^]*"command":"check"/]]) {
    const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
    let changes, log = '';
    host.stdout = host.stderr = text => { log += text; };
    const { changes: watch } = host.watchSupport;
    host.watchSupport.changes = dirs => changes = watch(dirs);
    const done = runCli(host, [...args, '--jobs', '2', '--cache-dir', watchCache()]);
    try {
      await waitForMatch(() => log, first, COLD_START_MS);
      await new Promise(resolve => setTimeout(resolve, 500));
      writeFileSync(nearer, '{"name":"inner","type":"module"}');
      await waitForMatch(() => log, then);
    } finally { changes?.close(); await done; }
    rmSync(nearer);
  }
});

test("watch recovers when a missing dependency appears below a new directory", { timeout: COLD_START_MS + 90000 }, async (t) => {
  factoryArchive();
  const root = watchDir(t, "lith-watch-negative-");
  const main = join(root, "app/main.ts");
  const generated = join(root, "generated");
  mkdirSync(join(root, "app"));
  mkdirSync(generated);
  writeFileSync(join(root, "package.json"), '{"name":"watch-negative","type":"module"}');
  const source = (prefix) => prefix + `
let last = -1;
setInterval(() => {
  const v = value();
  if (v !== last) { last = v; console.error("result=" + v); }
}, 10);`;
  writeFileSync(main, source("function value(): number { return 41; }"));
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /result=41/, COLD_START_MS);
  writeFileSync(main, source('import { value } from "../generated/data/config.js";'));
  await waitForMatch(w.getStderr, /TS2307/);
  mkdirSync(join(generated, "data"));
  const config = join(generated, "data/config.ts");
  writeFileSync(config, "export function value(): number { return 42; }");
  await waitForMatch(w.getStderr, /result=42/);
  writeFileSync(config, "export function value(): number { return 43; }");
  await waitForMatch(w.getStderr, /result=43/);
});

test('watch names settings it read once when package.json changes them', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-settings-');
  const main = join(dir, 'main.ts'), pkg = join(dir, 'package.json');
  const settings = lith => writeFileSync(pkg, JSON.stringify({ name: 'watch-settings', type: 'module', lith }));
  settings({ locales: ['en'] });
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /\[hot-ready\]/, COLD_START_MS);
  settings({ locales: ['en'], commands: { hello: './hello.ts' } });
  await waitForMatch(w.getStderr, /\[hot-revision\] /);
  assert.doesNotMatch(w.getStderr(), /\[hot-notice\]/);
  settings({ locales: ['en', 'de'] });
  await waitForMatch(w.getStderr, /\[hot-notice\] the "lith" settings in .*package\.json changed; run lith watch again/);
});

test('files of one save that arrive as separate changes end at the saved program, after an error and after a rollback', { timeout: COLD_START_MS + 60000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-split-');
  const main = join(dir, 'main.ts'), value = join(dir, 'value.ts'), bad = join(dir, 'bad.ts');
  const source = (head, expr) => `${head}\nfunction show(): string { return ${expr}; }\nsetInterval(() => console.error("now=" + show()), 25);\n`;
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-split","type":"module"}');
  writeFileSync(value, 'export function value(): string { return "one"; }\n');
  writeFileSync(main, source('import { value } from "./value.js";', 'value()'));
  await using w = spawnWatch(main, watchCache());
  await waitForMatch(w.getStderr, /now=one/, COLD_START_MS);
  await waitForMatch(w.getStderr, /\[hot-ready\]/);
  /** Writes one file and waits for the report of its revision and for what the program shows after it. */
  const step = async (file, text, report, shows) => {
    const from = w.getStderr().length;
    writeFileSync(file, text);
    const log = await waitForMatch(() => w.getStderr().slice(from), report);
    const after = from + log.length;
    await waitForMatch(() => w.getStderr().slice(after), new RegExp(`now=${shows}\\n[^]*now=${shows}\\n`));
    return w.getStderr().slice(after);
  };
  // A renamed export: the first file alone does not compile, the second completes the save.
  await step(value, 'export function renamed(): string { return "two"; }\n', /"decision":"error","code":"compile"[^]*\n/, 'one');
  const renamed = source('import { renamed } from "./value.js";', 'renamed()');
  await step(main, renamed, /"code":"HOT_APPLIED"[^]*\n/, 'two');
  // A module that throws arrives alone, then main.ts that imports it, then main.ts again: a change that was already read when
  // the first patch was rolled back must not count as done.
  await step(bad, 'export function three(): string { return "three"; }\nthrow new Error("not yet");\n', /"code":"no_patch"[^]*\n/, 'two');
  const three = source('import { three } from "./bad.js";', 'three()');
  await step(main, three, /"code":"HOT_ABORTED_INIT"[^]*\n/, 'two');
  assert.doesNotMatch(await step(main, three, /"code":"HOT_ABORTED_INIT"[^]*\n/, 'two'), /now=three/);
  // The repaired module brings the saved program. A late change of main.ts, which that round has read, starts no round and keeps it.
  await step(bad, 'export function three(): string { return "three"; }\n', /"code":"HOT_APPLIED"[^]*\n/, 'three');
  const repaired = w.getStderr().length;
  writeFileSync(main, three);
  await waitForMatch(() => w.getStderr().slice(repaired), /(?:now=three\n[^]*){20}/);
  await step(main, three.replace('three()', 'three() + "!"'), /"code":"HOT_APPLIED"[^]*\n/, 'three!');
  assert.doesNotMatch(w.getStderr().slice(repaired), /now=two|no_patch/);
  assert.doesNotMatch(w.getStderr(), /\[hot-restart\]/);
});

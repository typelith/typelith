// `lith watch` before it has a program: a save that lands while the first build still runs is not lost when that build fails.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/driver/cli.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { factoryArchive } from './support/factory-archive.mjs';
import { watchCache, watchDir } from './support/watch-process.mjs';

/**
 * The decisions of the rounds in `events`, without needless ones. FSEvents reports what was saved just before a watch began as well: the
 * driver has found that by itself, and the round for the event finds nothing to compile. No other system has such a round.
 */
function decisionsOf(events, log) {
  const needless = events.filter(event => event.decision === 'unchanged');
  assert.ok(process.platform === 'darwin' ? needless.length <= 1 : needless.length === 0, log);
  assert.deepEqual(needless.filter(event => event.cache.workerCompiledModules !== 0), [], log);
  return events.filter(event => !needless.includes(event)).map(event => event.decision).join();
}

for (const failing of ['back end', 'front end']) test(`a source saved while the ${failing} of the first build fails is built without another save`, { timeout: 150000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-watch-first-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'main.ts');
  const source = value => `const n: number = ${value};\nsetInterval(() => { console.log(n); }, 1000);\n`;
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  let log = '', saved = false;
  const save = () => { saved = true; writeFileSync(main, source(2)); };
  host.stderr = text => { log += text; };
  const { openLlvm } = host;
  // LLVM refuses the first unit it gets, after the front end has read its sources and before anything watches them
  if (failing === 'back end') host.openLlvm = () => {
    const llvm = openLlvm.call(host);
    const { parse } = llvm;
    llvm.parse = (...args) => {
      if (saved) return parse.apply(llvm, args);
      save();
      throw new Error('refused');
    };
    return llvm;
  };
  // No event ever arrives: only comparing the sources with what the build read can find the save. A type error is saved away
  // after it was reported and before anything watches.
  host.watchSupport.changes = () => {
    if (failing === 'front end' && !saved) save();
    return { close() {}, enqueue() {}, update() {}, async *[Symbol.asyncIterator]() {} };
  };
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-first","type":"module"}');
  writeFileSync(main, source(failing === 'back end' ? 1 : '"x"'));
  const code = await runCli(host, ['watch', '--run', main, '--jobs', '1', '--cache-dir', watchCache()]);
  assert.match(log, failing === 'back end' ? /refused/ : /TS2322/);
  assert.match(log, /\[hot-ready\]/, 'the save was lost');
  assert.equal(code, 0, log);
});

test('a source saved between the first read and the watch reaches the program, and check --watch', { timeout: 150000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-watch-gap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'main.ts');
  const source = n => `const n: number = ${n};\nsetInterval(() => { if (n < 0) console.log(n); }, 100);\n`;
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-gap","type":"module"}');
  writeFileSync(main, source(1));
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  let log = '', saved = false, changes;
  const events = [];
  const { openLlvm } = host, { changes: watch } = host.watchSupport;
  host.watchSupport.changes = dirs => changes = watch(dirs);
  host.watchSupport.report = event => { events.push(event.decision); changes.close(); };
  host.stderr = text => {
    log += text;
    if (text === '[hot-ready]\n') setTimeout(() => changes.close(), 15000).unref();
  };
  // The front end is done and nothing is watched yet
  host.openLlvm = () => {
    if (!saved) writeFileSync(main, source(2));
    saved = true;
    return openLlvm.call(host);
  };
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '1', '--cache-dir', watchCache()]), 0, log);
  assert.match(events.join(), /^(apply|restart)$/, log);

  log = '';
  let bad = false;
  const checker = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  checker.stderr = text => { log += text; };
  checker.watchSupport.changes = () => ({ close() {}, async *[Symbol.asyncIterator]() {}, update() {
    if (!bad) writeFileSync(main, source('"x"'));
    bad = true;
  } });
  assert.equal(await runCli(checker, ['check', main, '--watch', '--jobs', '1', '--cache-dir', watchCache()]), 1, log);
  assert.match(log, /TS2322/);
});

test('a missing import that is created before its directory is watched is built without another save', { timeout: 150000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-watch-came-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'app/main.ts');
  for (const made of ['app', 'generated']) mkdirSync(join(dir, made));
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-came","type":"module"}');
  const source = text => `${text}\nsetInterval(() => { if (value() < 0) console.log(value()); }, 100);\n`;
  const [plain, importing] = ['function value(): number { return 41; }', 'import { value } from "../generated/data/config.js";'].map(source);
  const create = () => {
    mkdirSync(join(dir, 'generated/data'));
    writeFileSync(join(dir, 'generated/data/config.ts'), 'export function value(): number { return 42; }\n');
  };
  writeFileSync(main, plain);
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  let log = '', made = false, changes;
  const { changes: watch } = host.watchSupport, events = [];
  host.stderr = text => {
    log += text;
    if (text === '[hot-ready]\n' && !log.includes('TS2307')) writeFileSync(main, importing);
  };
  host.watchSupport.report = event => {
    events.push(event);
    if (made && event.decision !== 'error') changes.close();
  };
  host.watchSupport.changes = dirs => {
    const { update, ...rest } = changes = watch(dirs);
    return { ...rest, [Symbol.asyncIterator]: () => changes[Symbol.asyncIterator](), update: next => {
      if (!made && log.includes('TS2307')) {
        made = true;
        create();
        setTimeout(() => changes.close(), 15000).unref();
      }
      update(next);
    } };
  };
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '1', '--cache-dir', watchCache()]), 0, log);
  assert.match(decisionsOf(events, log), /^error,(apply|restart)$/, log);

  rmSync(join(dir, 'generated/data'), { recursive: true });
  let rounds = 0;
  const checker = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  checker.stderr = () => { rounds++; };
  checker.watchSupport.changes = () => ({ close() {}, async *[Symbol.asyncIterator]() {}, update() { if (rounds === 1) create(); rounds++; } });
  assert.equal(await runCli(checker, ['check', main, '--watch', '--jobs', '1', '--cache-dir', watchCache()]), 0);
});

// The round that first imports from a directory begins to watch it. Nothing else reports what is saved there meanwhile.
for (const [when, text] of [['before it is watched', 'frontend phase reachability'], ['while the edit is applied', 'hot phase link']]) test(`a save in a directory that an edit has just begun to use reaches the program, ${when}`, { timeout: 150000 }, async (t) => {
  const dir = watchDir(t, 'lith-watch-new-'), main = join(dir, 'app/main.ts'), value = join(dir, 'other/value.ts');
  for (const made of ['app', 'other']) mkdirSync(join(dir, made));
  const source = text => `${text}\nsetInterval(() => { if (value() < 0) console.log(value()); }, 100);\n`;
  writeFileSync(value, 'export function value(): number { return 42; }\n');
  writeFileSync(main, source('function value(): number { return 41; }'));
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1' });
  let log = '', ready = false, saved = false, changes;
  const events = [], { changes: watch } = host.watchSupport;
  host.watchSupport.changes = dirs => changes = watch(dirs);
  host.stderr = text2 => {
    log += text2;
    if (ready && !saved && text2.startsWith(text)) { saved = true; writeFileSync(value, 'export function value(): number { return 43; }\n'); }
    if (text2 === '[hot-ready]\n') { ready = true; writeFileSync(main, source('import { value } from "../other/value.js";')); setTimeout(() => changes.close(), 20000).unref(); }
  };
  host.watchSupport.report = event => { events.push(event); if (events.filter(({ decision }) => decision !== 'superseded' && decision !== 'unchanged').length === 2) changes.close(); };
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '1', '--cache-dir', watchCache()]), 0, log);
  assert.match(decisionsOf(events, log), /^(superseded,(apply|restart)|(apply|restart),(apply|restart))$/, log);
  // the round that has the save
  assert.ok(events.findLast(({ decision }) => decision !== 'unchanged').files.includes(realpathSync(value)), log);
});

test('a first build that still fails once its missing import is there waits for the next save', { timeout: 150000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-watch-still-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'main.ts'), value = join(dir, 'value.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-still","type":"module"}');
  writeFileSync(main, 'import { value } from "./value.js";\nconst n: number = "x";\nconsole.log(n, value);\n');
  const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
  let log = '', waits = 0;
  host.stderr = text => { log += text; };
  // Each failed build watches anew. The import is created while the first one waits, and nothing happens after that.
  host.watchSupport.changes = () => {
    if (++waits > 3) throw new Error('it builds again without a change');
    return { close() {}, enqueue() {}, update() {}, async *[Symbol.asyncIterator]() {
      if (existsSync(value)) return;
      writeFileSync(value, 'export const value: number = 1;\n');
      yield { path: value, kind: 'update' };
    } };
  };
  assert.equal(await runCli(host, ['watch', '--run', main, '--jobs', '1', '--cache-dir', join(dir, 'cache')]), 1, log);
  assert.equal(waits, 2, log);
  assert.equal(log.match(/TS2307/g)?.length, 1, log);
  assert.equal(log.match(/TS2322/g)?.length, 2, log);
});

test('a watch that cannot start closes LLVM and removes its directory', { timeout: 150000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-watch-fail-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, 'main.ts');
  writeFileSync(join(dir, 'package.json'), '{"name":"watch-fail","type":"module"}');
  writeFileSync(main, 'setInterval(() => {}, 1000);\n');
  for (const failing of ['LLVM', 'the linker', 'the watcher']) {
    const host = createNodeCliHost({ ...process.env, LITH_LIBLITH_A: factoryArchive() });
    host.stderr = () => {};
    const { openLlvm, makeTempDir, toolchainOverrides } = host, made = [];
    let opened = 0, closed = 0;
    host.makeTempDir = prefix => { const made1 = makeTempDir.call(host, prefix); if (prefix === 'lith-watch-') made.push(made1); return made1; };
    host.openLlvm = () => {
      if (failing === 'LLVM') throw new Error('no LLVM');
      const llvm = openLlvm.call(host), { close } = llvm;
      opened++;
      llvm.close = () => { closed++; close.call(llvm); };
      return llvm;
    };
    if (failing === 'the linker') {
      const { exists } = host;
      host.exists = file => !file.endsWith('lithalloc.o') && exists(file);
      host.toolchainOverrides = () => ({ ...toolchainOverrides.call(host), allocator: undefined });
    }
    if (failing === 'the watcher') host.watchSupport.changes = () => { throw new Error('no watches left'); };
    assert.notEqual(await runCli(host, ['watch', '--run', main, '--jobs', '1', '--cache-dir', watchCache()]).catch(() => 1), 0);
    assert.equal(made.length, 1, failing);
    assert.equal(existsSync(made[0]), false, failing);
    assert.equal(closed, opened, failing);
  }
});

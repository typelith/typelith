// What `lith watch` decides, without a watch process: hot-reload plans, the reachability and epochs behind them, the hot channel,
// which changed paths count and when a restart is due.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { isIgnoredWatchPath, isMissingCandidateChange, isRelevantDependencyChange, isRelevantWatchChange, sourceDirsOf, watchedDirsOf } from '../src/driver/cli.ts';
import { devEmitContext } from '../src/driver/pipeline.ts';
import { classifyWatchRestart, HotConnection, HotImageState } from '../src/driver/watch/watch.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { checkoutAbi } from './support/rt-table.mjs';
import { compileSource } from './support/front-end.mjs';
import { runningImage } from './support/hot-image.mjs';
import { waitForMatch, watchDir } from './support/watch-process.mjs';

const hotManifest = () => ({ layoutHash: 1n, layoutSymbol: 'lith_layout_v1', hot: true, abi: checkoutAbi });

// Share only the immutable starting image within one group of edits. Each
// plan gets a new HotImageState, so reservations never leak between cases.
function planFixture() {
  const images = new Map();
  const manifest = hotManifest();
  async function prepare(source) {
    const fe = await compileSource(source, { stdClosure: true });
    const image = runningImage(fe, manifest);
    const old = devEmitContext(fe, manifest);
    const reused = new Set(old.view.initOrder.filter(k => k !== 'demo:main.ts'));
    return { old, reused, image };
  }
  return async (before, after) => {
    if (!images.has(before)) images.set(before, prepare(before));
    const [{ old, reused, image }, next] = await Promise.all([images.get(before), compileSource(after, { stdClosure: true })]);
    return new HotImageState(old).plan(devEmitContext(next, manifest), reused, 1, image);
  };
}

test('a body edit legalizes only the changed function and retains the resident caller', async () => {
  const source = n => `function edit(): number { return ${n}; }
    function stable(): number { return edit() + 1; }
    console.log(stable());`;
  const manifest = hotManifest();
  const [before, after] = await Promise.all([1, 2].map(n => compileSource(source(n), { stdClosure: true })));
  const image = new HotImageState(devEmitContext(before, manifest));
  const next = devEmitContext(after, manifest);
  const scratch = next.view.certScratch;
  const project = scratch.project.bind(scratch);
  const projected = [];
  scratch.project = fn => { projected.push(fn); return project(fn); };
  const reused = new Set(next.view.initOrder.filter(k => k !== 'demo:main.ts'));
  const plan = image.plan(next, reused, 1, runningImage(before, manifest));
  assert.equal(plan.issue, undefined);
  assert.ok(plan.unit);
  assert.equal(projected.length, 1);
  plan.accept();
});

test('H2 immutable class rows reject removals and changed member maps, version field edits', async () => {
  const hotPlan = planFixture();
  const src = body => `class A { x = 1; ${body} } export function f() { return new A().x; } console.log(f());`;
  const a = src('');
  assert.equal((await hotPlan(a, a)).issue, undefined);
  assert.equal((await hotPlan(a, 'export function f() { return 1; } console.log(f());')).issue.message, "[hot-restart] class 'A' removed");
  const plan = await hotPlan(a, src('y = 2;'));
  assert.equal(plan.issue, undefined);
  assert.match(plan.unit.llText, /call i32 @.*lith_hot_register/);
  assert.match(plan.unit.llText, /store ptr @"lith_tyid\.[^"]+\$g1", ptr @"lith_hot_alloc\./);
  assert.match(plan.unit.llText, /call i64 @.*lith_hot_field/);
  assert.equal((await hotPlan(a, src('#y = 2;'))).issue.code, 'fields');
  assert.equal((await hotPlan(a, src('m() { return 1; }'))).issue.message, "[hot-restart] class 'A' methods changed");
});

test('H2 fresh leaf, literal and selector patch without replacing the old hierarchy', async () => {
  const hotPlan = planFixture();
  assert.equal(
    (await hotPlan('export function f() { return 1; } console.log(f());',
      'class Point { x = 1; } export function f() { return new Point().x; } console.log(f());')).issue,
    undefined,
  );
  assert.equal(
    (await hotPlan('export function f() { return 1; } console.log(f());',
      'export class Point { x = 1; } export function f() { return new Point().x; } console.log(f());')).issue,
    undefined,
  );
  const inheritSrc = (parent) => `class A { x = 1; } class B { x = 2; } class C extends ${parent} {} export function f() { return new C().x; } console.log(f());`;
  const inheritance = await hotPlan(inheritSrc('A'), inheritSrc('B'));
  assert.equal(inheritance.issue.code, 'inheritance');
  assert.equal(inheritance.issue.moduleKey, 'demo:main.ts');
  assert.notEqual(inheritance.issue.before, inheritance.issue.after);
  assert.equal(inheritance.issue.message, "[hot-restart] class 'C' inheritance changed");
  assert.equal(
    (await hotPlan('export function f() { return 1; } console.log(f());',
      'export function f() { const o = { a: 1, get b() { return 2; } }; return o.a + o.b; } console.log(f());')).issue,
    undefined,
  );
  const selSrc = (call) => `class A { m() { return 1; } n() { return 2; } }
    class B extends A { override m() { return 3; } override n() { return 4; } }
    const xs: A[] = [new A(), new B()];
    export function f(i: number) { return xs[i]!.${call}(); } console.log(f(0));`;
  assert.equal((await hotPlan(selSrc('m'), selSrc('m').replace(']!.m();', ']!.m() + 1;'))).issue, undefined);
  const selector = await hotPlan(selSrc('m'), selSrc('n'));
  assert.equal(selector.issue, undefined);
  assert.match(selector.unit.llText, /define .*lith_ds/);
});

function hotHandshake(base) {
  return [
    { version: 1, type: 'dev.hello', role: 'hot', hotEpoch: 0 },
    { version: 1, type: 'dev.hotArena', hotVersion: 2, page: 4096, base, next: base, size: 64 * 1024 * 1024, symbols: [] },
  ];
}

test('local link failure leaves the hot channel protocol completely untouched (0 bytes written)', async () => {
  const host = createNodeCliHost();
  const shim = host.watchSupport.library();
  const hello = hotHandshake(0x10000000);
  const writes = [];
  const fakeChannel = {
    async read() { return hello.shift(); },
    async write(frame) { writes.push(frame); },
  };
  const conn = await HotConnection.open(fakeChannel, shim, createNodeCliHost().openRemoteJit);
  try {
    assert.deepEqual(writes, [{ version: 1, type: 'dev.ready' }, { version: 1, type: 'dev.run' }]);
    writes.length = 0;
    await assert.rejects(() => conn.commit(new Uint8Array([0, 1, 2, 3]), 'lith_patch_apply$v1', []));
    assert.equal(writes.length, 0, 'failed local link must not write to hot channel');
  } finally {
    conn.dispose();
  }
});

test('watchedDirsOf and isRelevantWatchChange cover ../shared/helper.ts and ignore build outputs', () => {
  const tracked = new Set(['/ws/app/main.ts', '/ws/shared/helper.ts']);
  assert.deepEqual(watchedDirsOf(tracked, '/ws/app/main.ts'), ['/ws/app', '/ws/shared']);
  assert.equal(isRelevantWatchChange('/ws/shared/helper.ts', tracked, ['/tmp/work']), true);
  assert.equal(isRelevantWatchChange('/ws/app/out/tmp', tracked, ['/tmp/work']), false);
  assert.equal(isRelevantWatchChange('/ws/app/out/bundle.ts', tracked, ['/tmp/work']), false);
  assert.equal(isRelevantWatchChange('/ws/app/prog.dSYM/Contents/Info.plist', tracked, ['/tmp/work']), false);
  assert.equal(isRelevantWatchChange('/tmp/work/patch.ll', tracked, ['/tmp/work']), false);
});

test('a directory on the way to a source reports its replacement, and only the project decides what a build output is', () => {
  const tracked = new Set(['/ws/out/app/src/main.ts']), sources = new Set(['/ws/out/app/src']), none = new Set();
  const relevant = path => isRelevantDependencyChange(path, tracked, sources, none, none, [], '/ws/out/app');
  assert.equal(relevant('/ws/out/app/src'), true);
  assert.equal(relevant('/ws/out/app/src/new.ts'), true);
  assert.equal(relevant('/ws/out/app/other'), false);
  assert.equal(isRelevantWatchChange('/ws/out/app/dist/new.ts', tracked, [], '/ws/out/app'), false);
});

/** What the Node host's watcher delivers for `dirs`, as paths below `root`; `until` waits for one of them. */
function watched(t, root, dirs) {
  const real = realpathSync(root);
  const changes = createNodeCliHost().watchSupport.changes(dirs.map(dir => join(root, dir)));
  t.after(() => changes.close());
  const seen = [];
  let polls = 0, delivered = 0;
  void (async () => { for await (const c of changes) { delivered++; seen.push(`${c.kind} ${relative(real, c.path)}`); } })();
  return { changes, seen, ready: async () => {
    // On macOS Node can lose a change that is made right after several calls of fs.watch (measured: in 3 rounds of 60, and in none after a pause of 50 ms)
    const probe = join(root, dirs[0], 'ready');
    for (let i = 0; !seen.length; i++) { assert.ok(i < 1000, 'the watch never began'); writeFileSync(probe, String(i)); await new Promise(resolve => setTimeout(resolve, 30)); }
    await new Promise(resolve => setTimeout(resolve, 200));
    seen.length = 0;
  }, until: async text => {
    // The count of polls tells a change that got lost from a process that hardly ran
    await waitForMatch(() => { polls++; return `${seen.join('\n')}\n(${delivered} changes, ${polls} polls)\n`; }, new RegExp(`^${text}$`, 'm'));
    seen.length = 0;
  } };
}

test('a watched directory that is replaced, or removed and created again, keeps reporting', { timeout: 60000 }, async (t) => {
  const root = watchDir(t, 'lith-watch-dirs-');
  for (const dir of ['app', 'shared/lib/deep', 'next/deep']) mkdirSync(join(root, dir), { recursive: true });
  const { changes, ready, until } = watched(t, root, ['app', 'shared/lib/deep']);
  await ready();
  const file = join(root, 'shared/lib/deep/a.ts');
  writeFileSync(file, '1');
  await until('update shared/lib/deep/a.ts');
  // A directory two levels above the watched one is swapped for another
  renameSync(join(root, 'shared/lib'), join(root, 'old'));
  renameSync(join(root, 'next'), join(root, 'shared/lib'));
  await until('update shared/lib/deep');
  writeFileSync(file, '2');
  await until('update shared/lib/deep/a.ts');
  rmSync(join(root, 'shared'), { recursive: true });
  await until('delete shared/lib/deep');
  // A round that fails meanwhile asks for the same directories again
  changes.update([join(root, 'app'), join(root, 'shared/lib/deep')]);
  mkdirSync(join(root, 'shared/lib/deep'), { recursive: true });
  await until('update shared/lib/deep');
  writeFileSync(file, '3');
  await until('update shared/lib/deep/a.ts');
});

test('a file written without a pause does not hold back the changes around it', { timeout: 60000 }, async (t) => {
  const root = watchDir(t, 'lith-watch-busy-');
  const { ready, until } = watched(t, root, ['.']);
  await ready();
  let n = 0;
  const busy = setInterval(() => writeFileSync(join(root, 'log.txt'), String(n++)), 2);
  t.after(() => clearInterval(busy));
  // On macOS node:fs begins to watch some time after `watch` has returned
  await until('update log.txt');
  writeFileSync(join(root, 'a.ts'), '1');
  await until('update a.ts');
});

test('a missing candidate makes only its own path relevant in the nearest existing directory, and .lith never', () => {
  // A probe for /work/node_modules/@lapisui/kit/package.json watches /work: only creating node_modules (or the file)
  // there is relevant, not the box's /work/joblock.json (an unrelated write must not invalidate the watch plan).
  const candidates = new Set(['/work/node_modules/@lapisui/kit/package.json', '/work/app/lith.theme.ts']);
  assert.equal(isMissingCandidateChange('/work/node_modules', candidates), true);
  assert.equal(isMissingCandidateChange('/work/node_modules/@lapisui/kit/package.json', candidates), true);
  assert.equal(isMissingCandidateChange('/work/app/lith.theme.ts', candidates), true);
  assert.equal(isMissingCandidateChange('/work/joblock.json', candidates), false);
  assert.equal(isMissingCandidateChange('/work/node', candidates), false);
  assert.equal(isMissingCandidateChange('/ws/shared/helper.ts', new Set(['/ws/shared/helper'])), true);
  assert.equal(isMissingCandidateChange('/work/app/.lith', candidates), false);
  assert.equal(isIgnoredWatchPath('/work/app/.lith/dev.json', ['/work/app/.lith']), true);
  assert.equal(isIgnoredWatchPath('/work/app/main.tsx', ['/work/app/.lith']), false);
  // /work is watched only for the candidate: a JSON file the box rewrites there is not a source change, while a new
  // source next to the tracked ones still is.
  const tracked = new Set(['/work/app/main.tsx']), sources = new Set(['/work/app']), dirs = new Set(['/work']);
  assert.equal(isRelevantDependencyChange('/work/joblock.json', tracked, sources, dirs, candidates, ['/work/app/.lith']), false);
  assert.equal(isRelevantDependencyChange('/work/node_modules', tracked, sources, dirs, candidates, ['/work/app/.lith']), true);
  assert.equal(isRelevantDependencyChange('/work/app/helper.ts', tracked, sources, dirs, candidates, ['/work/app/.lith']), true);
  assert.equal(isRelevantDependencyChange('/work/app/.lith/dev.json', tracked, sources, dirs, candidates, ['/work/app/.lith']), false);
});

test('a file that is no source makes only itself and its directory relevant, not what lies beside it', () => {
  const tracked = new Set(['/work/package.json', '/work/tsconfig.json', '/work/app/src/main.ts', '/work/app/locales/fr.po']);
  const sources = new Set(sourceDirsOf(tracked, '/work/app/src/main.ts', '/work/app')), none = new Set();
  const relevant = path => isRelevantDependencyChange(path, tracked, sources, none, none, [], '/work/app');
  assert.deepEqual([...sources], ['/work/app', '/work/app/src']);
  assert.equal(relevant('/work/joblock.json'), false);
  assert.equal(relevant('/work/app/locales/notes.json'), false);
  assert.equal(relevant('/work/package.json'), true);
  assert.equal(relevant('/work/app/locales/fr.po'), true);
  assert.equal(relevant('/work/app/locales'), true);
  assert.equal(relevant('/work/app/src/new.ts'), true);
  assert.equal(relevant('/work/app/lith.theme.ts'), true);
});

test('classifyWatchRestart enforces deterministic process-boundary precedence before in-process planning', () => {
  const none = { forceRestart: false, ffiChanged: false, relinkAssets: false, newShard: false, hasChannel: true };
  assert.equal(classifyWatchRestart(none), undefined);
  assert.equal(classifyWatchRestart({ ...none, hasChannel: false }).code, 'no_channel');
  assert.equal(classifyWatchRestart({ ...none, newShard: true, hasChannel: false }).code, 'shards');
  assert.equal(classifyWatchRestart({ ...none, relinkAssets: true, newShard: true, hasChannel: false }).code, 'assets');
  assert.equal(classifyWatchRestart({ ...none, ffiChanged: true, relinkAssets: true, newShard: true, hasChannel: false }).code, 'ffi');
  assert.equal(classifyWatchRestart({ forceRestart: true, ffiChanged: true, relinkAssets: true, newShard: true, hasChannel: false }).code, 'reload');
});

test('adding a top-level helper (even with arrows) does not renumber anonymous arrows in <module_init>', async () => {
  const { lowerModuleMir1 } = await import('../src/mir/pipeline/dev-pipeline.ts');
  const { printBody } = await import('../src/mir/ir/print.ts');
  const { FK_INIT } = await import('../src/mir/ir/body.ts');
  const source = (expr, extra = '') => `${extra}
class Counter { x = 0; }
const c = new Counter();
function value() { return ${expr}; }
let last = -1;
setInterval(() => { const n = value() + c.x; if (n !== last) { last = n; console.error('observed=' + n); } }, 2);`;
  const manifest = hotManifest();
  const before = await compileSource(source('20'), { stdClosure: true });
  const after = await compileSource(
    source('extra()', 'function extra() { const k = () => 31; return k(); }\n'),
    { stdClosure: true },
  );
  const state = new HotImageState(devEmitContext(before, manifest));
  const plan = state.plan(devEmitContext(after, manifest), new Set(), 1, runningImage(before, manifest));
  const initOf = (fe) => {
    const mod = lowerModuleMir1(fe.hirModules.get('demo:main.ts'), devEmitContext(fe, manifest).view);
    return printBody(mod, mod.funcs.find((f) => f.kind === FK_INIT).body);
  };
  assert.equal(plan.issue, undefined, `${initOf(before)}\nAFTER\n${initOf(after)}`);
  assert.match(plan.unit.llText, /lith_patch_apply/);
});

test('user-only update skips sourceFileNames RPC and defers Tier-0 writes until flushCache/dispose', async () => {
  const { createFrontendSession, InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner } = await import('../src/fe/index.ts');
  const host = createNodeCliHost();
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-fe-awfy-'));
  const dir = tmp.path;
  writeFileSync(join(dir, 'package.json'), '{"name":"awfy-fe","type":"module"}');
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, files: ['main.ts'] }));
  const main = join(dir, 'main.ts');
  writeFileSync(main, 'export function f(): number { return 1; }\nconsole.log(f());\n');

  let sourceFileNamesCalls = 0;
  const countingClient = host.openChecker(dir);
  const origSourceFileNames = countingClient.sourceFileNames.bind(countingClient);
  countingClient.sourceFileNames = async (snap, proj) => {
    sourceFileNamesCalls++;
    return origSourceFileNames(snap, proj);
  };

  const backing = new InMemoryFrontendCacheStore();
  let tirPuts = 0;
  let hirPuts = 0;
  const countingCache = {
    getTir: (k) => backing.getTir(k),
    putTir: (k, e) => { tirPuts++; backing.putTir(k, e); },
    getHir: (k) => backing.getHir(k),
    putHir: (k, e) => { hirPuts++; backing.putHir(k, e); },
  };

  const session = createFrontendSession(
    { tsconfigPath: join(dir, 'tsconfig.json'), stdRoot: host.stdRoot },
    { fs: host.frontendFs, checker: countingClient, cache: countingCache, workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
    { stdClosure: true, deferCacheWrites: true },
  );
  try {
    const r0 = await session.compile();
    assert.equal(r0.ok, true);
    assert.equal(sourceFileNamesCalls, 1);
    const tirPutsAfterCold = tirPuts;
    const hirPutsAfterCold = hirPuts;

    // User-only update with unchanged imports: skips sourceFileNames RPC and defers L1/L2 puts!
    writeFileSync(main, 'export function f(): number { return 2; }\nconsole.log(f());\n');
    const r1 = await session.compile([{ path: main, kind: 'update' }]);
    assert.equal(r1.ok, true);
    assert.ok(r0.program.reachableDefs);
    assert.equal(r1.program.reachableDefs, r0.program.reachableDefs, 'scalar edit should reuse the fixed point');
    assert.equal(sourceFileNamesCalls, 1, 'sourceFileNames RPC must be skipped on user-only update');
    assert.equal(tirPuts, tirPutsAfterCold, 'putTir must be deferred off critical path');
    assert.equal(hirPuts, hirPutsAfterCold, 'putHir must be deferred off critical path');

    // Explicit flush drains pending writes cleanly.
    session.flushCache();
    assert.ok(tirPuts > tirPutsAfterCold, 'flushCache must drain deferred TIR writes');
    assert.ok(hirPuts > hirPutsAfterCold, 'flushCache must drain deferred HIR writes');

    // Second deferred write must also flush automatically on dispose().
    const tirBeforeDispose = tirPuts;
    const hirBeforeDispose = hirPuts;
    writeFileSync(main, 'export function f(): number { return 3; }\nconsole.log(f());\n');
    const r2 = await session.compile([{ path: main, kind: 'update' }]);
    assert.equal(r2.ok, true);
    assert.equal(sourceFileNamesCalls, 1);
    assert.equal(tirPuts, tirBeforeDispose);
    assert.equal(hirPuts, hirBeforeDispose);
    await session.dispose();
    assert.ok(tirPuts > tirBeforeDispose, 'dispose() must flush deferred TIR writes');
    assert.ok(hirPuts > hirBeforeDispose, 'dispose() must flush deferred HIR writes');
  } finally {
    await session.dispose();
  }
});

test('timed hot ack read returns undefined when child never reaches idle point (triggers restart)', async () => {
  const host = createNodeCliHost();
  const shim = host.watchSupport.library();
  const hello = hotHandshake(0x20000000);
  const hangingChannel = {
    async read(timeoutMs) {
      if (hello.length) return hello.shift();
      assert.equal(timeoutMs, 40);
      // Simulate child stuck in an infinite loop: never sends ack, respects timeoutMs.
      await new Promise((r) => setTimeout(r, timeoutMs ?? 50));
      return undefined;
    },
    async write() {},
  };

  // Build a tiny real object file with `lith_patch_apply$v1`.
  const llvm = host.openLlvm();
  const machine = llvm.targetMachine({ triple: llvm.hostTriple(), cpu: llvm.hostCpu(), features: llvm.hostFeatures(), level: 1 });
  let obj;
  try {
    const mod = llvm.parse(Buffer.from('define i32 @"lith_patch_apply$v1"(ptr %iso) {\n  ret i32 0\n}\n'), 'hang.ll');
    try { mod.setTarget(machine); mod.verify(); obj = mod.emitObject(machine); } finally { mod.dispose(); }
  } finally { machine.dispose(); llvm.close(); }

  const conn = await HotConnection.open(hangingChannel, shim, createNodeCliHost().openRemoteJit);
  try {
    const res = await conn.commit(obj, 'lith_patch_apply$v1', [], 40);
    assert.equal(res.applied, false);
    assert.match(res.reason, /idle point/);
  } finally {
    conn.dispose();
  }
});

test('watch reuses reachability when an edit switches between interned numeric literals', async (t) => {
  const { watchFixtureSource } = await import('../../../tools/bench.mjs');
  const { createFrontendSession, InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner } = await import('../src/fe/index.ts');
  const host = createNodeCliHost();
  const dir = watchDir(t, 'lith-watch-literals-');
  const main = join(dir, 'main.ts');
  const session = createFrontendSession(
    { tsconfigPath: join(dir, 'tsconfig.json'), stdRoot: host.stdRoot },
    { fs: host.frontendFs, checker: host.openChecker(dir), cache: new InMemoryFrontendCacheStore(),
      workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
    { stdClosure: true },
  );
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"demo","type":"module"}');
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, compilerOptions: { moduleDetection: 'force' }, files: ['main.ts'] }));
    writeFileSync(main, watchFixtureSource(9));
    const first = await session.compile();
    assert.equal(first.ok, true);
    writeFileSync(main, watchFixtureSource(10));
    const next = await session.compile([{ path: main, kind: 'update' }]);
    assert.equal(next.ok, true);
    assert.ok(first.program.reachableDefs);
    assert.ok(next.program.reachableDefs === first.program.reachableDefs, 'scalar edit rebuilt reachability');
    const cold = await compileSource(watchFixtureSource(10), { stdClosure: true });
    assert.deepEqual(next.program.reachableDefs, cold.program.reachableDefs);
  } finally {
    await session.dispose();
  }
});

test('a changed numeric Reflect key invalidates reachability', async (t) => {
  const { createFrontendSession, InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner } = await import('../src/fe/index.ts');
  const host = createNodeCliHost();
  const dir = watchDir(t, 'lith-watch-key-');
  const main = join(dir, 'main.ts');
  const source = n => `class C { get 12() { return "a"; } get 34() { return "b"; } get named() { return "c"; } }
export function pick() { return Reflect.get<unknown>(new C(), ${n}); }`;
  const session = createFrontendSession(
    { tsconfigPath: join(dir, 'tsconfig.json'), stdRoot: host.stdRoot },
    { fs: host.frontendFs, checker: host.openChecker(dir), cache: new InMemoryFrontendCacheStore(),
      workers: new InlineSerialWorkerPool(), macros: new NoopMacroRunner() },
    { stdClosure: true },
  );
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"demo","type":"module"}');
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, files: ['main.ts'] }));
    writeFileSync(main, source(12));
    const first = await session.compile();
    assert.equal(first.ok, true);
    writeFileSync(main, source(34));
    const next = await session.compile([{ path: main, kind: 'update' }]);
    assert.equal(next.ok, true);
    const cold = await compileSource(source(34), { stdClosure: true });
    // Other numeric accesses in std can already keep both getters live.
    // Verify invalidation by identity, then force an observable edge change.
    assert.notEqual(first.program.reachableDefs, next.program.reachableDefs);
    assert.deepEqual(next.program.reachableDefs, cold.program.reachableDefs);
    writeFileSync(main, source('"named"'));
    const named = await session.compile([{ path: main, kind: 'update' }]);
    assert.equal(named.ok, true);
    const namedCold = await compileSource(source('"named"'), { stdClosure: true });
    assert.notDeepEqual(first.program.reachableDefs, namedCold.program.reachableDefs);
    assert.deepEqual(named.program.reachableDefs, namedCold.program.reachableDefs);
  } finally {
    await session.dispose();
  }
});

test('Canary H1 Cat to Dog keeps the same physical return but cannot skip the old caller', async () => {
  const { checkHotPatch, hotGeneration } = await import('../src/driver/hot-reload/hot-admit.gen.ts');
  const { subtypeEvidence } = await import('../src/hir/types/subtype-driver.ts');
  const { HotTypes } = await import('../src/driver/hot-reload/hot-evidence.ts');
  const { lowerModuleMir1, instantiateModuleDev } = await import('../src/mir/pipeline/dev-pipeline.ts');
  const source = name => `class Cat { cat = 1; } class Dog { dog = 2; }
    function pick(): ${name} { return new ${name}(); }
    export function read(): number { return pick().${name.toLowerCase()}; }
    console.log(read());`;
  const extract = async (name, previous) => {
    const input = devEmitContext(await compileSource(source(name), { stdClosure: true }), hotManifest());
    const seg = input.hirModules.get('demo:main.ts');
    const types = new HotTypes(input, previous, [seg]);
    const instances = instantiateModuleDev(input.view, lowerModuleMir1(seg, input.view));
    const pick = instances.find(i => i.defKey.endsWith('#pick'));
    const read = instances.find(i => i.defKey.endsWith('#read'));
    const row = Array.from({ length: seg.declCount }, (_, i) => i).find(i => seg.getDecl(i).name === 'pick');
    return { types, signature: types.signature(input, seg, row, pick),
      callee: types.body(input, pick, 0), caller: types.body(input, read, 1) };
  };
  const before = await extract('Cat');
  const after = await extract('Dog', before.types);
  const ctx = after.types.ctx;
  const prior = before.signature, next = after.signature;
  assert.equal(prior.result, next.result);
  assert.notEqual(prior.signature, next.signature);
  const slot = { key: 0, generation: 0, prior, next, callers: Int32Array.of(1),
    edges: subtypeEvidence(ctx, next.signature, prior.signature) ?? [] };
  assert.equal(hotGeneration(ctx, slot), 1);
  const batch = { ctx, slots: [slot], retained: [before.caller], changed: [after.callee], fields: [] };
  assert.equal(checkHotPatch(batch), false, 'same registers do not license the stale caller');
  assert.equal(checkHotPatch({ ...batch, changed: [...batch.changed, after.caller] }), true);
});

test('H1 async edit keeps a generation-specific step and closure TypeInfo', async () => {
  const hotPlan = planFixture();
  const source = n => `async function work() { await Promise.resolve(1); return ${n}; }
    export function invoke() { return work(); } console.log(invoke());`;
  const plan = await hotPlan(source(1), source(2));
  assert.equal(plan.issue, undefined);
  assert.match(plan.unit.llText, /lith_fslot\.[\da-f]+\$g1/);
  assert.match(plan.unit.llText, /lith_cthunk\.[\da-f]+\.default\$g1/);
  assert.match(plan.unit.llText, /lith_tyid\.[\da-f]+\$g1/);
});

test('H4 replays only scalar const writes, preserving unrelated top-level effects', async () => {
  const hotPlan = planFixture();
  const source = (value, log = 'once') =>
    `const x = ${value}; export function f() { return x; } console.log("${log}");`;
  for (const [a, b] of [['0', '1'], ['true', 'false'], ['"a"', '"b"']]) {
    const plan = await hotPlan(source(a), source(b));
    assert.equal(plan.issue, undefined);
    assert.match(plan.unit.llText, /store i64 %scalar\.0/);
    assert.doesNotMatch(plan.unit.llText, /once/);
  }
  for (const [a, b] of [[source('0'), source('1', 'twice')],
    [source('0').replace('const', 'let'), source('1').replace('const', 'let')],
    [source('{a:1}'), source('{a:2}')], [source('0'), source('Math.random()')]]) {
    assert.equal((await hotPlan(a, b)).issue?.code, 'module_init');
  }
});

test('H4 rejects an already initialized importer snapshot', async () => {
  const manifest = hotManifest();
  const program = n => compileSource(
    'import { x } from "./config.js"; const snapshot = x; export function read() { return snapshot; } console.log(read());',
    { stdClosure: true }, { 'config.ts': `export const x: number = ${n};` });
  const old = await program(1);
  const before = devEmitContext(old, manifest);
  const reused = new Set(before.view.initOrder.filter(k => k !== 'demo:config.ts'));
  const plan = new HotImageState(before).plan(devEmitContext(await program(2), manifest), reused, 1, runningImage(old, manifest));
  assert.equal(plan.issue?.code, 'module_init');
  assert.equal(plan.issue.symbol, 'demo:main.ts#<init>');
});

test('H4 mixed edits require a default for a missing singleton field', async () => {
  const hotPlan = planFixture();
  const source = (n, field) => `
    const count = ${n};
    class State { ${field} }
    const state = new State();
    export function read() { return count + String(state); }`;
  const old = source(1, 'constructor() {}');
  const unsafe = await hotPlan(old, source(2, 'required: string; constructor() { this.required = String(42); }'));
  assert.equal(unsafe.issue?.code, 'required_field');
  const safe = await hotPlan(old, source(2, 'extra = 3; constructor() {}'));
  assert.equal(safe.issue, undefined);
});

for (const type of ['{ value: T }', 'T[]', 'Box<T>', '{ next?: NodeOf<T>; value: T }']) {
  test('rejects shallow cross-epoch evidence for ' + type, async () => {
    const source = t => `class Box<T> { value?: T; }
      interface NodeOf<T> { next?: NodeOf<T>; value: T; }
      class A { data?: ${type.replaceAll('T', t)}; }
      export function make() { return new A(); } console.log(make());`;
    const plan = await planFixture()(source('number'), source('string'));
    assert.equal(plan.issue?.code, 'fields');
  });
}

test('follows recursive interface expansions even when the field keeps its nominal key', async () => {
  const source = t => `interface Link { next?: Link; value: ${t}; }
    class A { data?: Link; }
    export function make() { return new A(); } console.log(make());`;
  const plan = await planFixture()(source('number'), source('string'));
  assert.equal(plan.issue?.code, 'fields');
});

test('rejected plans do not spend generations, registered aborts do', async () => {
  const manifest = hotManifest();
  const program = n => compileSource(`
    class A { x = 1; ${n ? 'y = 2;' : ''} }
    export function read() { return new A().x + ${n}; }
    console.log(read());`, { stdClosure: true });
  const old = await program(0);
  const known = runningImage(old, manifest);
  const image = new HotImageState(devEmitContext(old, manifest));
  image.inspectBodies(); // reads the whole image, for the looks at its state below
  const next = devEmitContext(await program(1), manifest);
  const reused = new Set(next.view.initOrder.filter(k => k !== 'demo:main.ts'));
  const sig = image.modules.get('demo:main.ts').instances.get('demo:main.ts#read').signature;
  const row = sig.row;
  const rejected = image.plan(next, reused, 1, known, phase => { if (phase === 'mir') sig.row = -1; });
  assert.equal(rejected.issue?.code, 'hot_certificate');
  sig.row = row;
  const first = image.plan(next, reused, 1, known);
  assert.ok(/lith_tyid\.[^"]+\$g1"/.test(first.unit.llText));
  first.reserve();
  const retry = image.plan(next, reused, 2, known);
  assert.match(retry.unit.llText, /lith_tyid\.[^"]+\$g2"/);
});

test('strict replay rejects a poisoned field tier on both sides', async () => {
  const { checkHotPatch } = await import('../src/driver/hot-reload/hot-admit.gen.ts');
  const input = devEmitContext(await compileSource(`
    class A { x = 1; }
    function write(a: A) { a.x = 2; }
    write(new A());`, { stdClosure: true }), hotManifest());
  const image = new HotImageState(input);
  image.inspectBodies();
  const cert = image.modules.get('demo:main.ts').instances.get('demo:main.ts#write').certificate;
  const batch = { ctx: image.types.ctx, slots: [], fields: [], changed: [], retained: [] };
  for (const side of ['changed', 'retained']) {
    assert.equal(checkHotPatch({ ...batch, [side]: [cert] }), true);
    assert.equal(checkHotPatch({ ...batch, [side]: [{ ...cert, tier: () => -1 }] }), false);
  }
  assert.equal(typeof cert.complete, 'function');
});

// A module of the image is read only when a plan needs it: across modules the plan must be the one over the whole image.
async function planBothWays(before, after, edited) {
  const manifest = hotManifest();
  const program = ({ 'main.ts': main, ...rest }) => compileSource(main, { stdClosure: true }, rest);
  const decide = async whole => {
    const fe = await program(before);
    const old = devEmitContext(fe, manifest);
    const image = new HotImageState(old);
    if (whole) image.inspectBodies();
    const reused = new Set(old.view.initOrder.filter(k => k !== edited));
    const plan = image.plan(devEmitContext(await program({ ...before, ...after }), manifest), reused, 1, runningImage(fe, manifest));
    return { message: plan.issue?.message, code: plan.issue?.code, symbol: plan.issue?.symbol, added: [...plan.added ?? []].sort(),
      modules: [...plan.modules ?? []].sort(), text: plan.unit?.llText.split('\n').sort().join('\n') };
  };
  const [read, whole] = [await decide(false), await decide(true)];
  assert.deepEqual(read, whole);
  return read;
}

test('a changed field of a class reaches a module that gets its instances through another and never names it', async () => {
  const files = {
    'a.ts': 'export class A { x: number = 1; }',
    'c.ts': 'import { A } from "./a.js"; export function make() { return new A(); }',
    'b.ts': 'import { make } from "./c.js"; export function read() { return make().x; }',
    'main.ts': 'import { read } from "./b.js"; console.log(read());',
  };
  const added = await planBothWays(files, { 'a.ts': 'export class A { x: number = 1; y: number = 2; }' }, 'demo:a.ts');
  assert.equal(added.message, undefined);
  const retyped = await planBothWays(files, { 'a.ts': 'export class A { x: number | string = 1; }' }, 'demo:a.ts');
  assert.equal(retyped.message, undefined);
});

test('a changed constant or global reaches its readers behind a re-export', async () => {
  const files = body => ({
    'a.ts': 'export const K = 1; export const g = 2;',
    'c.ts': 'export { K, g } from "./a.js";',
    'b.ts': `import { K, g } from "./c.js"; ${body}`,
    'main.ts': 'import { read } from "./b.js"; console.log(read());',
  });
  const edit = { 'a.ts': 'export const K = 3; export const g = 2;' };
  const inBody = await planBothWays(files('export function read() { return K + g; }'), edit, 'demo:a.ts');
  assert.equal(inBody.message, undefined);
  const inInit = await planBothWays(files('const twice = K * 2; export function read() { return twice + g; }'), edit, 'demo:a.ts');
  assert.equal(inInit.code, 'module_init');
});

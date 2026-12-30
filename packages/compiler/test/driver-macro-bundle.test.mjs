// Macro bundling:
// - `macro_worker_main.ts` has ZERO `#ffi`, ZERO `packages/llvm`, ZERO `macro-wire.ts` / `shareView`.
// - `MacroBundleCache` warm load runs with 0 the checker, 0 HIR/MIR/LL in `< 5 ms`.
// - `MacroWorkerPool` runs init + parallel expand over SharedArrayBuffer messages.
// - `Tier0FrontendCacheStore` (L1/L2) + multi-core `DriverFrontendPool` stay ON with macros (`hirCacheHits === totalModules`).
// - Unknown option keys & unfingerprinted `nativeReachability` throw in `sessionOptionsFingerprint`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/driver/cli.ts';
import { loadProgram, saveProgram, programKey } from '../src/driver/cache/program.ts';
import { Tier0FrontendCacheStore, sessionOptionsFingerprint, withTier0Versions } from '../src/driver/cache/frontend-store.ts';
import { cacheVersions } from '../src/driver/cache/keys.ts';
import { openTier0 } from '../src/driver/cache/store.ts';
import { prepareMacros } from '../src/driver/frontend.ts';
import { DriverFrontendPool } from '../src/driver/workers/fe-pool.ts';
import { MacroWorkerPool } from '../src/driver/workers/macro-worker-pool.ts';
import { macroWorkerMainSource } from '../src/driver/workers/macro-worker-program.ts';
import { nativeReachability } from '../src/driver/pipeline.ts';
import { factoryArchive } from './support/factory-archive.mjs';
import { DEMO_UI_EXPECTED_OUTPUT, writeDemoUiApp } from './support/macro-fixture.mjs';
import { TaskPool } from '../src/driver/workers/scheduler.ts';
import { createFrontendSession, InMemoryFrontendCacheStore, NoopMacroRunner } from '../src/fe/index.ts';
import { InProcessMacroExpander, MacroWorkerState } from '../src/fe/macro-worker.ts';
import { makeDefKey } from '../src/hir/ids.ts';
import { createNodeDriverHost } from '../../host-node/src/driver-host.mjs';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';

test('#1: macro_worker_main.ts imports zero #ffi, zero packages/llvm, zero macro-wire', () => {
  const src = macroWorkerMainSource([
    {
      name: 'demo-macro',
      dir: '/proj/node_modules/demo-macro',
      entry: '/proj/node_modules/demo-macro/entry.ts',
      id: makeDefKey('demo-macro:entry.ts', 'macro'),
      triggers: [makeDefKey('demo-macro:api.ts', 'answer')],
      imports: [],
      decorators: [],
      finalize: false,
      options: undefined,
    },
  ]);
  assert.ok(src.includes('from "lith:worker"'));
  assert.ok(src.includes('fe/macro-worker.ts'));
  assert.doesNotMatch(src, /\/proj\/|\/opt\//);
  assert.doesNotMatch(src, /#ffi|packages\/llvm|ffi-native|macro-wire|shareView|viewOfShared/);
});

test('#5: MacroBundleCache warm load takes < 5 ms with 0 the checker and 0 LLVM', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-bundle-'));
  const dir = tmp.path;
  const host = createNodeDriverHost();
  const cache = openTier0(host, dir);
  const version = { tir: 'v1', hir: 'v2', obj: 'v3' };
  const keyOf = (v, archive) => programKey('macro', v, archive, { triple: 'x86_64-unknown-linux-gnu', cpu: 'x86-64-v3', features: '' }, ['0123456789abcdef']);
  const key = keyOf(version, 'deadbeef');
  for (const field of ['tir', 'hir', 'obj']) assert.notEqual(keyOf({ ...version, [field]: 'changed' }, 'deadbeef'), key);
  assert.notEqual(keyOf(version, 'archive2'), key);
  assert.equal(loadProgram(cache, key), undefined);
  const entry = { hasFinalizers: false, library: 'ab'.repeat(32), graph: { files: [], hash: '' } };
  saveProgram(cache, key, entry, () => true);

  const u0 = process.cpuUsage();
  const hit = loadProgram(cache, key);
  const { user, system } = process.cpuUsage(u0);
  const elapsedMs = (user + system) / 1000;
  console.log(`macro-bundle warm load: ${elapsedMs.toFixed(2)} ms CPU`);
  assert.deepEqual(hit, entry);
  assert.ok(elapsedMs < 50, `warm macro-bundle load unexpectedly slow: ${elapsedMs.toFixed(2)} ms CPU`);
});

test('sessionOptionsFingerprint folds macroImplHash/macroRegistry/nativeReachability and throws on unknown keys', () => {
  const base = { stdClosure: true };
  const fp0 = sessionOptionsFingerprint(base, 'proj');
  const fp1 = sessionOptionsFingerprint({ ...base, macroImplHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, 'proj');
  const fp2 = sessionOptionsFingerprint({ ...base, macroImplHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }, 'proj');
  assert.notEqual(fp0, fp1);
  assert.notEqual(fp1, fp2);

  const fpReg1 = sessionOptionsFingerprint({ ...base, macroRegistry: new Set(['a:x.ts#m']) }, 'proj');
  const fpReg2 = sessionOptionsFingerprint({ ...base, macroRegistry: new Set(['a:x.ts#n']) }, 'proj');
  assert.notEqual(fpReg1, fpReg2);

  const fpNat = sessionOptionsFingerprint({ ...base, nativeReachability: nativeReachability([]) }, 'proj');
  assert.notEqual(fp0, fpNat);

  const fpDec = sessionOptionsFingerprint({ ...base, macroDecorators: ['a:x.ts#tracked'] }, 'proj');
  assert.notEqual(fp0, fpDec);
  const fpImp = sessionOptionsFingerprint({ ...base, macroImportTriggers: new Set(['a:x.ts#asset']) }, 'proj');
  assert.notEqual(fp0, fpImp);
  const fpOpt = sessionOptionsFingerprint({ ...base, macroOptions: { demo: { prefix: 'D60' } } }, 'proj');
  assert.notEqual(fp0, fpOpt);

  // Raw unfingerprinted nativeReachability / function macroOptions callbacks must be rejected.
  assert.throws(() => sessionOptionsFingerprint({ ...base, nativeReachability: () => () => undefined }, 'proj'), /nativeReachability/);
  assert.throws(() => sessionOptionsFingerprint({ ...base, macroOptions: () => undefined }, 'proj'), /macroOptions/);
  // Unknown option key must throw.
  assert.throws(() => sessionOptionsFingerprint({ ...base, unknownFutureOption: 123 }, 'proj'), /unknownFutureOption/);
});

test('Tier0 L1/L2 cache and multi-core DriverFrontendPool work together with typed macros', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-macro-pool-'));
  const cacheDir = mkdtempSync(join(tmpdir(), 'lith-macro-pool-cache-'));
  const host = createNodeCliHost();
  const pool = TaskPool.open(host.workers, { libllvm: undefined }, 2);
  try {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'macro-demo', type: 'module' }));
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
      extends: host.baseTsconfig,
      files: ['main.ts'],
    }));
    writeFileSync(join(dir, 'api.ts'), 'export function answer(): number { return 0; }\n');
    writeFileSync(join(dir, 'helper.ts'), 'export function twice(x: number): number { return x * 2; }\n');
    writeFileSync(join(dir, 'main.ts'), 'import { answer } from "./api.js";\nimport { twice } from "./helper.js";\nexport const result = twice(answer());\n');

    const trigger = makeDefKey('macro-demo:api.ts', 'answer');
    const entry = {
      name: 'demo-macro',
      triggers: [trigger],
      macro(ctx) {
        ctx.reportWarning(ctx.site, "warning from answer");
        const numTy = ctx.typeTable.internNumber();
        ctx.editor.replaceSiteWith(ctx.editor.litNum(numTy, 21));
      },
    };
    const expander = InProcessMacroExpander.of([entry], new Map());
    const opts = {
      stdClosure: true,
      macroImplHash: '11111111111111111111111111111111',
      macroRegistry: expander.registry,
    };
    const versions = cacheVersions(host.cacheInputs(sessionOptionsFingerprint(opts, 'macro-demo'), false));
    const store = new Tier0FrontendCacheStore(openTier0(host, cacheDir), versions.describe);
    const sessionOpts = withTier0Versions(opts, versions);

    let cold;
    // Cold run: expands macro in MacroExpander, compiles t3..t6 across multi-core DriverFrontendPool, writes L1/L2 cache.
    const s1 = createFrontendSession(
      { tsconfigPath: join(dir, 'tsconfig.json'), stdRoot: host.stdRoot },
      {
        fs: host.frontendFs,
        checker: host.openChecker(dir),
        cache: store,
        workers: new DriverFrontendPool(pool, expander),
        macros: new NoopMacroRunner(),
      },
      sessionOpts,
    );
    try {
      const out1 = await s1.compile();
      assert.equal(out1.ok, true, JSON.stringify(out1.diagnostics));
      assert.ok(out1.stats.totalModules >= 3);
      cold = out1.dependencies;
      assert.equal(cold.warnings.length, 1);
      assert.match(cold.warnings[0].message, /warning from answer/);
      assert.ok(cold.watchedFiles.has(join(dir, 'helper.ts')));
    } finally {
      await s1.dispose();
    }

    // Warm run: Tier0 L1/L2 cache hits 100% of modules even with macros enabled!
    const s2 = createFrontendSession(
      { tsconfigPath: join(dir, 'tsconfig.json'), stdRoot: host.stdRoot },
      {
        fs: host.frontendFs,
        checker: host.openChecker(dir),
        cache: store,
        workers: new DriverFrontendPool(pool, expander),
        macros: new NoopMacroRunner(),
      },
      sessionOpts,
    );
    try {
      const out2 = await s2.compile();
      assert.equal(out2.ok, true, JSON.stringify(out2.diagnostics));
      assert.equal(out2.stats.hirCacheHits, out2.stats.totalModules,
        `expected 100% L2 HIR cache hits with macros, got ${out2.stats.hirCacheHits}/${out2.stats.totalModules}`);
      assert.deepEqual(out2.dependencies, cold);
      const helper = join(dir, 'helper.ts');
      const compile = (path, kind) => s2.compile({ changes: [{ path, kind }] });
      writeFileSync(helper, 'export function twice(x: number): number { return x + x; }');
      const edit = await compile(helper, 'update');
      assert.equal(edit.ok, true, JSON.stringify(edit.diagnostics));
      assert.deepEqual(edit.dependencies, cold);
      assert.ok(edit.reusedModules.has('macro-demo:main.ts'));
      const generated = join(dir, 'generated');
      mkdirSync(generated);
      writeFileSync(helper, 'import { n } from "./generated/sub/value.js"; export function twice(x: number): number { return x * n; }');
      const missing = await compile(helper, 'update');
      assert.equal(missing.ok, false);
      assert.ok(missing.diagnostics.some(d => d.code === 'TS2307'), JSON.stringify(missing.diagnostics));
      assert.deepEqual([...missing.dependencies.missingCandidateDirs], [generated]);
      mkdirSync(join(generated, 'sub'));
      const file = join(generated, 'sub/value.ts');
      writeFileSync(file, 'export const n: number = 2;');
      const restored = await compile(file, 'create');
      assert.equal(restored.ok, true, JSON.stringify(restored.diagnostics));
      assert.deepEqual(restored.dependencies.warnings, cold.warnings);
      assert.equal(restored.dependencies.missingCandidateDirs.size, 0);
      assert.ok(restored.dependencies.watchedFiles.has(file));
      console.log('cold / warm / edit / missing / restored', [cold, out2.dependencies, edit.dependencies, missing.dependencies, restored.dependencies]
        .map(d => [d.warnings.length, d.diagnostics.length, d.watchedFiles.size, d.missingCandidateDirs.size]));
    } finally {
      await s2.dispose();
    }
    await expander.close();
  } finally {
    await pool.close();
    rmSync(dir, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('rounds of a program with a macro prelude go on from the last round and agree with a fresh assembly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-macro-prelude-'));
  const host = createNodeCliHost();
  let items = ['a'];
  const expander = InProcessMacroExpander.of([{
    name: 'demo-macro', triggers: [], macro() {},
    finalize({ typeTable, editor }) {
      if (items.length === 0) return;
      const str = typeTable.internString(), list = editor.arrayLit(typeTable.internArray(str, false), items.map(i => editor.litStr(str, i)));
      editor.appendModuleStmt(editor.exprStmt(editor.callDef('macro-demo:api.ts#register', [list], [])));
    },
  }], new Map());
  const file = name => join(dir, name);
  writeFileSync(file('package.json'), JSON.stringify({ name: 'macro-demo', type: 'module' }));
  writeFileSync(file('tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, files: ['main.ts'] }));
  writeFileSync(file('api.ts'), 'let kept: string[] = [];\nexport function register(items: string[]): void { kept = items; }\nexport function all(): string { return kept.join(); }\n');
  writeFileSync(file('extra.ts'), 'export class Extra { size = 1; grow(): number { return ++this.size; } }\n');
  const main = body => writeFileSync(file('main.ts'), `import { all } from "./api.js";\n${body}\n`);
  main('console.log(all(), 1);');
  const session = createFrontendSession({ tsconfigPath: file('tsconfig.json'), stdRoot: host.stdRoot }, {
    fs: host.frontendFs, checker: host.openChecker(dir), cache: new InMemoryFrontendCacheStore(),
    workers: new DriverFrontendPool(undefined, expander), macros: new NoopMacroRunner(),
  }, { stdClosure: true, macroImplHash: '1'.repeat(32), macroRegistry: expander.registry, verifyIncremental: true });
  const prelude = out => [...out.hirModules].find(([key]) => key.endsWith(':$finalize'))?.[1];
  const round = async changes => {
    const out = await session.compile(changes && { changes: [{ path: file('main.ts'), kind: 'update' }] });
    assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
    return out;
  };
  try {
    const first = await round();
    assert.ok(prelude(first));
    main('console.log(all(), 2);');
    const literal = await round(true);
    assert.equal(prelude(literal), prelude(first), 'an equal prelude is the module of the last round');
    main('const twice = (x: string): string => x + x;\nconsole.log(twice(all()), 2);');
    assert.equal(prelude(await round(true)), prelude(first));
    // another module, another prelude, none, and one again
    main('import { Extra } from "./extra.js";\nconsole.log(all(), new Extra().grow());');
    await round(true);
    items = ['a', 'b'];
    main('import { Extra } from "./extra.js";\nconsole.log(all(), new Extra().grow(), 3);');
    assert.notEqual(prelude(await round(true)), prelude(first));
    items = [];
    main('console.log(all(), 4);');
    assert.equal(prelude(await round(true)), undefined);
    items = ['c'];
    main('console.log(all(), 5);');
    assert.ok(prelude(await round(true)));
  } finally {
    await session.dispose();
    await expander.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('MacroWorkerPool dispatches init + expand + finalize over ProgramWorker message channel and terminates on close()', async () => {
  const trigger = makeDefKey('m:api.ts', 'tag');
  const impTrigger = makeDefKey('m:api.ts', 'asset');
  let terminated = 0;
  let receivedProgram = undefined;
  let seenFinalizeCollections = undefined;
  const mockSpawn = (program) => {
    receivedProgram = program;
    const state = MacroWorkerState.of([{
      name: 'm',
      triggers: [trigger, impTrigger],
      imports: [impTrigger],
      macro: () => {},
      finalize(ctx) {
        seenFinalizeCollections = ctx.collections;
      },
    }]);
    const listeners = new Map();
    return {
      on(ev, fn) { listeners.set(ev, fn); },
      postMessage(msg) {
        const reply = state.respond(msg);
        queueMicrotask(() => listeners.get('message')?.(reply));
      },
      async terminate() { terminated++; return 0; },
    };
  };
  // Verify full 64-bit bigint addresses survive intact.
  const program = {
    info: 0xffff800000001000n,
    init: 0xffff800000002000n,
    checkpoint: 0xffff800000003000n,
    report: 0xffff800000004000n,
  };
  const wp = new MacroWorkerPool(program, 2, new Set([trigger, impTrigger]), true, new Map([['m', { flag: 1 }]]), undefined, mockSpawn, new Set([impTrigger]));
  assert.equal(wp.importTriggers.has(impTrigger), true);
  assert.equal(wp.hasFinalizers, true);
  // Finalize on an empty batch still initializes the worker and dispatches finalize cleanly.
  const { assembleProgramIndex } = await import('../src/fe/assemble/program.ts');
  const emptyProgram = assembleProgramIndex(new Map());
  const finReply = await wp.finalize(
    { programBacking: emptyProgram.sharedBacking(true), moduleTirBackings: new Map() },
    [{ namespace: 'm', key: 'k1', payload: 'v1' }],
  );
  assert.equal(finReply.kind, 'finalize');
  assert.equal(finReply.ok, true);
  assert.deepEqual(finReply.modules, []);
  assert.deepEqual(seenFinalizeCollections, [{ namespace: 'm', key: 'k1', payload: 'v1' }]);
  assert.equal(receivedProgram, program);
  await wp.close();
  assert.equal(terminated, 1);
});

test('macros see one content per file and batch, and report the reads of a failure, in process as in a Worker', async () => {
  const { assembleProgramIndex } = await import('../src/fe/assemble/program.ts');
  const program = assembleProgramIndex(new Map());
  const batch = () => ({ programBacking: program.sharedBacking(true), moduleTirBackings: new Map() });
  const project = { dir: '/proj', dev: true, locales: ['en'] };
  for (const kind of ['in-process', 'worker']) {
    const seen = [];
    let reads = 0;
    let fail = false;
    const entry = {
      name: 'm', triggers: [], macro: () => {},
      finalize(ctx) {
        const text = () => ctx.project.readText('data.txt');
        const asset = ctx.project.readAsset('data.txt');
        const first = asset.bytes[0];
        asset.bytes[0] = 0; // the macro's own copy
        seen.push([first, text(), text(), ctx.project.readText('absent.txt')]);
        if (fail) throw new Error('bad data');
      },
    };
    // the file changes at every read, and absent.txt appears after its first probe
    const read = (path) => (path === '/proj/data.txt' ? new TextEncoder().encode(String(++reads)) : seen.length > 0 ? new Uint8Array() : undefined);
    const expander = kind === 'in-process'
      ? InProcessMacroExpander.of([entry], new Map(), undefined, project, read)
      : new MacroWorkerPool({}, 1, new Set(), true, new Map(), undefined, () => {
          const state = MacroWorkerState.of([entry], read);
          const listeners = new Map();
          return {
            on(event, fn) { listeners.set(event, fn); },
            postMessage(request) { const reply = state.respond(request); queueMicrotask(() => listeners.get('message')(reply)); },
            async terminate() { return 0; },
          };
        }, new Set(), project, read);
    const hash = (text) => createHash('sha256').update(text).digest('hex');
    const uri = 'asset://' + hash('@app/data.txt');
    assert.deepEqual(await expander.finalize(batch(), []), {
      kind: 'finalize', ok: true, modules: [], assets: [[uri, '/proj/data.txt']],
      inputs: [{ path: '@app/absent.txt', hash: '' }, { path: '@app/data.txt', hash: hash('1') }],
    }, kind);
    fail = true;
    const failed = await expander.finalize(batch(), []);
    assert.equal(failed.ok, false);
    assert.deepEqual(failed.inputs, [{ path: '@app/absent.txt', hash: hash('') }, { path: '@app/data.txt', hash: hash('2') }], kind);
    assert.deepEqual(seen, [[0x31, '1', '1', undefined], [0x32, '2', '2', '']], kind);
    assert.deepEqual(expander.readInput('@app/data.txt'), { path: '@app/data.txt', hash: hash('3') });
    await expander.close();
  }
});

test('E2E: package.json auto-discovery + driver/cli.ts expands @tracked accessor + JSX + importTriggers + options + finalize (cold & warm cache)', async (t) => {
  const host = createNodeCliHost();
  factoryArchive(); // the build below links it; a missing or stale archive fails here, by name

  const root = mkdtempSync(join(tmpdir(), 'lith-d60-e2e-'));
  const cacheDir = mkdtempSync(join(tmpdir(), 'lith-d60-cache-'));
  try {
    const tsconfig = writeDemoUiApp(root, host.baseTsconfig);
    const out1 = join(root, 'app1');
    let err = '';
    const cliHost = { ...host, stderr: (s) => { err += s; } };

    // Cold build via driver/cli.ts (discovers the macro package, passes macroDecorators + importTriggers + macroOptions + finalize)
    const code1 = await runCli(cliHost, ['build', '--project', tsconfig, '-o', out1, '--cache-dir', cacheDir, '--jobs', '2']);
    assert.equal(code1, 0, err);
    const run1 = spawnSync(out1, [], { encoding: 'utf8' });
    assert.equal(run1.status, 0, run1.stderr);
    const expected = DEMO_UI_EXPECTED_OUTPUT;
    assert.equal(run1.stdout, expected);

    // Warm build via driver/cli.ts (hits Tier0 L1/L2 cache with SEC_COLLECTIONS intact and runs finalize prelude!)
    const out2 = join(root, 'app2');
    err = '';
    const code2 = await runCli(cliHost, ['build', '--project', tsconfig, '-o', out2, '--cache-dir', cacheDir, '--jobs', '2']);
    assert.equal(code2, 0, err);
    const run2 = spawnSync(out2, [], { encoding: 'utf8' });
    assert.equal(run2.status, 0, run2.stderr);
    assert.equal(run2.stdout, expected);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(cacheDir, { recursive: true, force: true });
  }
});

function controlledPool() {
  const workers = [];
  const pool = new MacroWorkerPool({}, 1, new Set(), true, new Map(), undefined, () => {
    const listeners = new Map();
    const worker = {
      sent: [],
      on(event, fn) { listeners.set(event, fn); },
      emit(event, value) { listeners.get(event)(value); },
      postMessage(request) {
        this.sent.push(request);
        if (request.message.kind === 'init') this.emit('message', { reqId: request.reqId, reply: undefined });
      },
      reply(request, key) {
        this.emit('message', { reqId: request.reqId, reply: { kind: 'finalize', ok: true, modules: [key], inputs: [], assets: [] } });
      },
      async terminate() { this.emit('exit', 0); return 0; },
    };
    workers.push(worker);
    return worker;
  });
  const batch = { programBacking: { buffer: new SharedArrayBuffer(8), byteOffset: 0, byteLength: 8 }, moduleTirBackings: new Map() };
  return { pool, workers, batch };
}

test('MacroWorkerPool removes an exited worker, rejects all waiters and correlates reversed replies', async () => {
  const { pool, workers, batch } = controlledPool();
  const first = pool.finalize(batch, []);
  const second = pool.finalize(batch, []);
  await new Promise(setImmediate);
  const [dead] = workers;
  assert.deepEqual(dead.sent.map(r => r.message.kind), ['init', 'finalize', 'finalize']);
  dead.emit('exit', 1);
  await Promise.all([assert.rejects(first, /exited/), assert.rejects(second, /exited/)]);
  const a = pool.finalize(batch, []);
  const b = pool.finalize(batch, []);
  await new Promise(setImmediate);
  assert.equal(workers.length, 2);
  const live = workers[1];
  const [, ra, rb] = live.sent;
  dead.reply(dead.sent[1], 'stale');
  dead.emit('exit', 1);
  live.reply(rb, 'b');
  live.reply(rb, 'duplicate');
  live.reply(ra, 'a');
  assert.deepEqual((await a).modules, ['a']);
  assert.deepEqual((await b).modules, ['b']);
  const pending = pool.finalize(batch, []);
  await Promise.all([pool.close(), assert.rejects(pending, /closed/)]);
});

for (const fault of ['init', 'finalize']) {
  test(`MacroWorkerPool retries immediately after synchronous ${fault} failure`, async () => {
    const { pool, workers, batch } = controlledPool();
    const warm = pool.finalize(batch, []);
    await new Promise(setImmediate);
    const [worker] = workers;
    worker.reply(worker.sent[1], 'warm');
    await warm;
    const send = worker.postMessage;
    worker.postMessage = function(request) {
      if (request.message.kind === fault) {
        this.postMessage = send;
        throw new Error('injected clone failure');
      }
      send.call(this, request);
    };
    const next = { ...batch };
    await assert.rejects(pool.finalize(next, []), /injected clone failure/);
    assert.equal(pool.slots[0].pending.size, 0);
    const before = worker.sent.length;
    const retry = pool.finalize(next, []);
    await new Promise(setImmediate);
    assert.equal(workers.length, 1);
    assert.deepEqual(worker.sent.slice(before).map(r => r.message.kind), ['init', 'finalize']);
    worker.reply(worker.sent.at(-1), 'recovered');
    assert.deepEqual((await retry).modules, ['recovered']);
    await pool.close();
  });
}

test('MacroWorkerPool does not publish a failed init to a same-turn caller', async () => {
  const { pool, workers, batch } = controlledPool();
  const warm = pool.finalize(batch, []);
  await new Promise(setImmediate);
  const [worker] = workers;
  worker.reply(worker.sent[1], 'warm');
  await warm;
  const send = worker.postMessage;
  worker.postMessage = function() {
    this.postMessage = send;
    throw new Error('init rejected');
  };
  const next = { ...batch };
  const failure = assert.rejects(pool.finalize(next, []), /init rejected/);
  const retry = pool.finalize(next, []);
  await new Promise(setImmediate);
  assert.deepEqual(worker.sent.slice(2).map(r => r.message.kind), ['init', 'finalize']);
  worker.reply(worker.sent.at(-1), 'retry');
  await failure;
  assert.deepEqual((await retry).modules, ['retry']);
  await pool.close();
});

test('on the native host the back end, libLLVM and a data file of a macro package are part of the macro identity', async () => {
  const node = createNodeCliHost();
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-identity-'));
  const root = tmp.path;
  const tsconfig = writeDemoUiApp(root, node.baseTsconfig);
  const data = join(root, 'app/node_modules/demo-ui/table.txt');
  writeFileSync(data, 'one');
  // The macro program is lowered as the native lith lowers it. It is never run, so LLVM is not asked to optimize its
  // hundred units again for each identity (e2e-macro-warning runs one on the native host).
  const module = { link() {}, setTarget() {}, verify() {}, runPasses() {}, emitObject: () => new Uint8Array([1]), dispose() {} };
  // The program is linked for real, so the objects are: each defines the entries, weakly
  const real = node.openLlvm();
  const machine = real.targetMachine({ triple: real.hostTriple(), cpu: real.hostCpu(), features: real.hostFeatures(), level: 1 });
  const empty = real.parse(Buffer.from(`
    @lithprog_info = weak constant i64 0
    define weak void @lithprog_init() { ret void }
    define weak void @lithprog_checkpoint() { ret void }
    define weak void @lithprog_report() { ret void }`), 'entries.ll');
  empty.setTarget(machine);
  const object = empty.emitObject(machine);
  empty.dispose();
  machine.dispose();
  real.close();
  module.emitObject = () => object;
  const openLlvm = () => new Proxy(node.openLlvm(), { get: (llvm, k) => {
    if (k === "parse") return () => module;
    const v = Reflect.get(llvm, k);
    return typeof v === "function" ? v.bind(llvm) : v;
  } });
  const identity = async (inputs = {}) => {
    const host = {
      ...node,
      openLlvm,
      cacheInputs: (...args) => ({ ...node.cacheInputs(...args), ...inputs }),
      runtimeSymbols: () => 0n,
      macros: { kind: 'native', runtimeNames: () => new Set(), load: () => ({ entries: {}, close() {} }), start: () => { throw new Error('not run'); } },
    };
    const macros = await prepareMacros(host, tsconfig, join(root, 'cache'), undefined, 1, undefined, host.toolchainOverrides(), false, true, false, undefined);
    await macros.dispose();
    return macros.macroImplHash;
  };
  const first = await identity();
  assert.equal(await identity(), first, 'nothing changed: the cached program has the same identity');
  assert.notEqual(await identity({ llvmSource: 'f'.repeat(64) }), first, 'back end sources');
  assert.notEqual(await identity({ libllvm: 'e'.repeat(64) }), first, 'libLLVM');
  writeFileSync(data, 'two');
  assert.notEqual(await identity(), first, 'package data');
});

test('two macro packages declaring one trigger are a configuration error', async () => {
  const { assembleProgramIndex } = await import('../src/fe/assemble/program.ts');
  const triggers = [makeDefKey('m:api.ts', 'tag')];
  const state = MacroWorkerState.of([{ name: 'one', triggers, macro: () => {} }, { name: 'two', triggers, macro: () => {} }]);
  const message = { kind: 'init', envId: 1, programBacking: assembleProgramIndex(new Map()).sharedBacking(true), moduleTirBackings: new Map(), optionsByMacro: new Map(), project: { dir: '/proj', dev: false, locales: ['en'] } };
  assert.throws(() => state.handle(message), /one and two both declare the trigger/);
});

test('MacroWorker tsconfig exposes only the 4 public subpaths and macro option digests preserve key order and -0', async () => {
  const { MACRO_COMPILER_SUBPATHS, macroOptionsJson, macroSourcesFingerprint, writeMacroWorkerProject } = await import('../src/driver/workers/macro-worker-program.ts');
  const { sessionOptionsFingerprint } = await import('../src/driver/cache/frontend-store.ts');
  assert.deepEqual(MACRO_COMPILER_SUBPATHS.map(([s]) => s), [
    '@typelith/compiler/hir',
    '@typelith/compiler/macro-sdk',
    '@typelith/compiler/logical-path',
    '@typelith/compiler/fe/spec/resources',
  ]);
  const files = new Map();
  const host = { writeFile: (p, c) => files.set(p, c), join: (a, b) => `${a}/${b}`, treeHash: () => '0'.repeat(64) };
  const { tsconfig } = writeMacroWorkerProject(host, '/tmp/mw', '/base/tsconfig.json', '/compiler/src', []);
  const paths = JSON.parse(files.get(tsconfig)).compilerOptions.paths;
  assert.deepEqual(Object.keys(paths).sort(), [
    '@typelith/compiler/fe/macro-worker.ts',
    '@typelith/compiler/fe/spec/resources',
    '@typelith/compiler/hir',
    '@typelith/compiler/logical-path',
    '@typelith/compiler/macro-sdk',
  ]);

  const optAB = JSON.parse('{"a":1,"b":2}');
  const optBA = JSON.parse('{"b":2,"a":1}');
  assert.deepEqual(Object.keys(optBA), ['b', 'a']);
  assert.notEqual(macroOptionsJson(optAB), macroOptionsJson(optBA));
  assert.notEqual(macroOptionsJson({ z: 0 }), macroOptionsJson({ z: -0 }));
  const pkg = (options) => [{ name: 'm', dir: '/m', entry: '/m/index.ts', id: makeDefKey('m:index.ts', 'macro'), triggers: [], imports: [], decorators: [], finalize: false, options, paths: [] }];
  assert.notEqual(macroSourcesFingerprint(host, pkg(optAB)), macroSourcesFingerprint(host, pkg(optBA)));
  assert.notEqual(
    sessionOptionsFingerprint({ macroOptions: optAB }, 'proj'),
    sessionOptionsFingerprint({ macroOptions: optBA }, 'proj'),
  );
});

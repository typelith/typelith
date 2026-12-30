import test from 'node:test';
import { lapisBoundary } from '../gates/boundaries.mjs';
import { checkResults, records } from '../gates/acceptance.mjs';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { copyFileSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import * as ts from '../lib/typescript.mjs';
import { nodePlan, cargoPlan, discoverCargo, exactlyOnce, selectedTests, testDiscovery, tracked } from '../gates/test-files.mjs';
import { suiteById } from '../gates/catalogue.mjs';
import { analyzeImpact, needsLapisDist, nodeFileInScope } from '../gates/scope.mjs';
import { byHand, checkStrayTests, strayTests } from '../gates/stray-tests.mjs';
import { detourAlarms, readChanges } from '../check-detour-diff.mjs';
import { check } from '../gates/unsafe-boundary.mjs';
import { crossRootEscapes } from '../gates/repo-boundary.mjs';
import { productionEdges } from '../../formal/consumers.mjs';
import { outputMismatch, red } from '../fuzz/fuzz-mir.mjs';

function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

test('the Linux desktop suite parses and registers the scrollbar probe once', () => {
  const file = join(import.meta.dirname, '../../tests/linux-env/real.mjs');
  execFileSync(process.execPath, ['--check', file]);
  assert.equal(readFileSync(file, 'utf8').split('lapis-kit scroll-window').length - 1, 1);
});

test('a nested tracked test cannot disappear from the plan or run twice', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  const root = join(import.meta.dirname, "../..");
  const tree = tracked(root);
  const path = process.env.PATH;
  try {
    process.env.PATH = dir.path;
    assert.ok(nodePlan(root, tree)["node-tests"].includes("tools/test/gate-coverage.test.mjs"));
    // gates.mjs --files: a name that would run nothing, or that another step runs, is an error
    const pick = name => [...selectedTests(root, [join(root, name)], nodePlan(root, tree))];
    for (const name of ["tools/test/gate-coverage.test.mjs", "packages/compiler/test/driver-watch-e2e.test.mjs"]) assert.deepEqual(pick(name), [name]);
    assert.throws(() => pick("tools/test/no-such.test.mjs"), /is not a tracked Node test/);
    assert.throws(() => pick("tools/test/inspector-session.test.mjs"), /--step inspector-e2e/);
  } finally { process.env.PATH = path; }
  const file = 'packages/p/test/ui/nested/new.test.mjs';
  write(dir.path, file, '');
  for (const args of [['init', '-q'], ['add', file]]) execFileSync('git', args, { cwd: dir.path });
  const files = tracked(dir.path);
  assert.throws(() => exactlyOnce(files, { node: [] }), /unassigned/);
  assert.throws(() => exactlyOnce(files, { node: files, formal: files }), /node \+ formal/);
  exactlyOnce(files, { node: files });
});

test('a contract test outside packages/ follows the packages it imports', () => {
  const host = analyzeImpact(['packages/host-node/src/lith/cli.mjs']);
  assert.equal(nodeFileInScope('tools/test/platform-contracts.test.mjs', 'all', host), true);
  assert.equal(nodeFileInScope('tools/test/platform-contracts.test.mjs', 'all', analyzeImpact(['packages/clipboard/src/index.ts'])), false);
});

test('editor and camera tests each require the archive-derived Lapis declarations', () => {
  for (const file of ['packages/lapis-editor/test/engine.test.mjs', 'packages/camera/test/web.test.mjs']) {
    assert.equal(needsLapisDist(file), true, file);
  }
  assert.equal(needsLapisDist('packages/compiler/test/driver-cli.test.mjs'), false);
});

test('moving a golden and editing it at its new place both block', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.email=test@example.org', '-c', 'user.name=test', ...args], { cwd: dir.path });
  git('init', '-q');
  const old = 'tests/lapis/traces/core/x.expected', next = 'tests/lapis/traces/theme/x.expected';
  write(dir.path, old, 'gold');
  git('add', '.');
  git('commit', '-qm', 'base');
  git('rm', old);
  write(dir.path, next, 'gold');
  git('add', '.');
  git('commit', '-qm', 'move');
  write(dir.path, next, 'different');
  git('commit', '-qam', 'edit');
  for (const [a, b] of [['HEAD~2', 'HEAD~1'], ['HEAD~1', 'HEAD']]) {
    const alarms = detourAlarms(readChanges(a, b, dir.path)).join('\n');
    assert.match(alarms, /forbidden-expected-change/);
  }
  assert.match(detourAlarms([{ path: 'tests/trace/own/deviation-one/main.ts', removed: true, lines: [] }]).join(), /forbidden-deviation/);
});

test('production callers are resolved independently of the reviewed inventory', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  const files = ['kernel.gen.ts', 'nested/caller.ts'];
  write(dir.path, files[0], 'export function helper() { return true; } export function pub() { return helper(); }');
  write(dir.path, files[1], 'import * as k from "../kernel.gen.ts"; k.pub(); k.helper();');
  const inventory = { 'kernel.gen.ts': { internal: 'helper', 'nested/caller.ts': 'pub' } };
  assert.match(productionEdges(ts, dir.path, files, inventory).join(), /Unregistered production reference: nested\/caller.ts .*#helper/);
  write(dir.path, files[1], 'import { pub as call } from "../kernel.gen.ts"; export const ok = call();');
  assert.deepEqual(productionEdges(ts, dir.path, files, inventory), []);
  write(dir.path, files[1], 'import { pub as call } from "../kernel.gen.ts"; call();');
  assert.match(productionEdges(ts, dir.path, files, inventory).join(), /Discarded production result: nested\/caller.ts/);
  write(dir.path, files[1], 'import { pub } from "../kernel.gen.ts"; const _ = pub();');
  assert.match(productionEdges(ts, dir.path, files, inventory).join(), /Discarded production result: nested\/caller.ts/);
  write(dir.path, files[1], 'import type { pub } from "../kernel.gen.ts"; pub();');
  assert.match(productionEdges(ts, dir.path, files, inventory).join(), /Missing production call/);
  write(dir.path, files[1], 'import { pub } from "../kernel.gen.ts";');
  assert.match(productionEdges(ts, dir.path, files, inventory).join(), /Missing production call/);
});

test('new Cargo features and unknown required combinations are blocking', () => {
  const pkg = { id: 'p', name: 'p', features: { unknown: [] }, targets: [] };
  const metadata = { packages: [pkg], workspace_members: ['p'], workspace_default_members: [] };
  assert.throws(() => cargoPlan(metadata), /unknown feature combination/);
  pkg.features = {};
  pkg.targets.push({ test: true, 'required-features': ['unknown'] });
  assert.throws(() => cargoPlan(metadata), /unknown required features/);
});

test('the plan does not read the manifest of the checker, whose sources a fresh checkout lacks, and refuses tests that would not run', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  const tree = ['crates/lith-checker/Cargo.toml', 'crates/lith-checker/src/lib.rs'];
  write(dir.path, tree[0], '[package]\nname = "lith-checker"\nversion = "0.0.0"\n[workspace]\n[dependencies]\ntsrs = { path = "../../out/tsrs" }\n');
  write(dir.path, tree[1], '// #[test]\n');
  assert.deepEqual(discoverCargo(dir.path, tree), { cargo: {}, members: 0 });
  write(dir.path, tree[1], '#[cfg(test)]\nmod tests { #[test] fn a() {} }\n');
  assert.throws(() => discoverCargo(dir.path, tree), /no Cargo step runs the tests in crates\/lith-checker\/src\/lib\.rs/);
});

test('light discovery checks scripts without Cargo and heavy discovery checks Cargo features', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  const tree = ['Cargo.toml', 'crates/lith-db/Cargo.toml'], nodeFiles = () => ({ 'node-tests': ['a.test.mjs'] });
  const crate = features => write(dir.path, tree[1], `[package]\nname = "lith-db"\nversion = "0.0.0"\nedition = "2021"\n[features]\n${features}`);
  write(dir.path, tree[0], '[workspace]\nmembers = ["crates/*"]\nresolver = "2"\n');
  write(dir.path, 'crates/lith-db/src/lib.rs', '');
  copyFileSync(new URL('../../rust-toolchain.toml', import.meta.url), join(dir.path, 'rust-toolchain.toml')); // rustup may have no default
  crate('test-codecs = []\n');
  const path = process.env.PATH;
  try {
    process.env.PATH = dir.path;
    const green = testDiscovery(dir.path, tree, nodeFiles, {});
    assert.equal(green.ok, true, green.why);
    assert.equal(green.why, '1 Node files');
  } finally { process.env.PATH = path; }
  assert.equal(discoverCargo(dir.path, tree).members, 1);
  crate('test-codecs = []\nbrand-new = []\n');
  assert.throws(() => discoverCargo(dir.path, tree), /lith-db: unknown feature combination brand-new/);
  assert.match(testDiscovery(dir.path, [...tree, "tests/probe/lost.sh"], nodeFiles, {}).why, /^tests\/probe\/lost\.sh: nothing runs this script/);
  const gates = readFileSync(new URL('../gates.mjs', import.meta.url), 'utf8');
  const [, script] = /run\("linux-real", "bash", \["([^"]+)"\]/.exec(gates);
  assert.ok(!Object.values(byHand).flat().includes(script));
  assert.match(gates, /!existsSync\(environment\)\) return \{ ok: false, notRun: true,/, 'missing linux-real prerequisites must exit 2');
  // test-discovery is a light row of the catalogue, the light gates are those rows, and its step calls testDiscovery
  assert.equal(suiteById('check/test-discovery').light, true);
  assert.match(gates, /const lightGates = SUITES\.filter\(row => row\.light\)\.map\(row => gateOf\(row, LIGHT\[row\.step\]\)\);/);
  assert.match(gates.slice(gates.indexOf('const LIGHT = {'), gates.indexOf('\n};', gates.indexOf('const LIGHT = {'))), /"test-discovery": \(\) => testDiscovery\(root\),/);
});

test('the repository boundary check resolves inherited aliases, symlink targets and package dependencies', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  const root = join(dir.path, 'lith');
  write(root, 'config/base.json', '{"compilerOptions":{"baseUrl":"..","paths":{"alias/*":["external/*"]}}}');
  write(root, 'tsconfig.json', '{"extends":"./config/base.json","references":[{"path":"../other"}]}');
  write(root, 'package.json', '{"dependencies":{"pkg":"file:../pkg"}}');
  symlinkSync(dir.path, join(root, 'external'));
  const hits = crossRootEscapes(root).join('\n');
  for (const pattern of [/external/, /other/, /pkg/]) assert.match(hits, pattern);
});

test('nested Cargo manifests and both safe library roots are checked', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  write(dir.path, 'crates/lith-core/nested/Cargo.toml', '[dependencies.lapis-host]\nversion="0"');
  for (const name of ['lapis-edit', 'lith-inspector']) write(dir.path, 'crates/' + name + '/src/lib.rs', '');
  assert.equal(check(dir.path).problems.length, 3);
});

test('unsafe-boundary blocks cfg-disabled forbid, aliased FFI, asm!, nested braces in extern, and unauthorized subcrates', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  write(dir.path, 'crates/lith/src/lib.rs', '#[cfg(any())]\n#![forbid(unsafe_code)]\n');
  write(dir.path, 'crates/lapis-edit/src/lib.rs', '#![forbid(unsafe_code)]\nuse libc as c;\n#[cfg_attr(unix, link(name = "m"))]\nfn f() { unsafe { core::arch::asm!("nop"); } }\n');
  write(dir.path, 'crates/lapis-gpu/src/apple_metal.rs', 'extern "C" { fn lgm_ok(); fn evil() { if true {} } fn bad_call(); }\n');
  write(dir.path, 'crates/lith-core/sneaky/Cargo.toml', '[package]\nname = "sneaky"\n');
  write(dir.path, 'crates/lith-core/sneaky/src/lib.rs', 'extern "C" { fn hidden(); }\n');
  write(dir.path, 'crates/lith-core/napi/Cargo.toml', '[package]\nname = "lith-core-napi"\n');
  write(dir.path, 'crates/lith-core/napi/lib.rs', 'extern "C" { fn napi_allowed(); }\n');
  const problems = check(dir.path).problems.join('\n');
  assert.match(problems, /crates\/lith\/src\/lib\.rs: missing #!\[forbid\(unsafe_code\)\]/);
  assert.match(problems, /crates\/lapis-edit\/src\/lib\.rs:2: libc/);
  assert.match(problems, /crates\/lapis-edit\/src\/lib\.rs:3: #\[link\]/);
  assert.match(problems, /crates\/lapis-edit\/src\/lib\.rs:4: asm!/);
  assert.match(problems, /crates\/lapis-gpu\/src\/apple_metal\.rs:1: extern block/);
  assert.match(problems, /crates\/lith-core\/sneaky\/src\/lib\.rs:1: extern block/);
  assert.doesNotMatch(problems, /crates\/lith-core\/napi\/lib\.rs/);
});

test('assignment alone, skipped contracts and unchanged frames are not evidence', () => {
  const emit = records.find(r => r.issue === 91);
  assert.throws(() => checkResults(emit, ['ASSIGN node-tests ' + emit.test]), /Missing/);
  const result = { file: emit.test, success: true, passed: 4, skipped: 1 };
  assert.throws(() => checkResults(emit, ['RESULT ' + JSON.stringify(result)]), /failed/);
});

test('rejects handwritten segment access and abbreviated types in both consumers', () => {
  for (const dir of ['packages/lapis/src/host/', 'packages/db/src/']) {
    for (const code of [
      'new DataView(segment.buffer)', 'new DataView(shared, 4)',
      'Atomics.store(u, 16 + i, value)', 'Atomics.load(page, offset + 0x10)',
      'Atomics.compareExchange(words, 0, before, after)',
      'interface UiCommitSeg {}', 'type SabHeader = number', 'class DrawCmdQueue {}',
    ]) {
      assert.ok(lapisBoundary(dir + 'nested/view.ts', code), code);
      assert.equal(lapisBoundary(dir + 'view.gen.ts', code), null);
    }
    assert.equal(lapisBoundary(dir + 'view.ts', `
      // interface EventSeg {}
      type Segment = number;
      const message = "new DataView(segment)";
      const part = new Uint8Array(8);
      new DataView(part.buffer);
      Atomics.store(words, index, 16);
    `), null);
  }
  assert.equal(lapisBoundary('packages/lapis/src/host/protocol/segments.ts', 'Atomics.load(u, 16)'), null);
  assert.equal(lapisBoundary('packages/db/src/core/segment.ts', 'new DataView(shared)'), 'new DataView(shared)');
});

test('the internals of Lapis stay private to the libraries on top', () => {
  const kit = 'packages/lapis-kit/src/button.tsx';
  const probe = "import { renderNativeTest } from '@lapisui/core/native-test'";
  assert.equal(lapisBoundary('tests/lapis/traces/core/view.tsx', probe), null);
  for (const code of [probe, "import {} from '../../lapis/src/dom/elements.ts'"]) assert.ok(lapisBoundary(kit, code), code);
  assert.equal(lapisBoundary(kit, "import {} from '@lapisui/core/bridge'"), null);
  assert.equal(lapisBoundary('packages/lapis/package.json', '{"exports":{"./signals":"./src/signals/index.ts"}}'), null);
  for (const key of ['./native-test', './host/window', './*'])
    assert.ok(lapisBoundary('packages/lapis/package.json', JSON.stringify({ exports: { [key]: './src/x.ts' } })), key);
});

test('only enumerated and imported modules are covered by a directory URL', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  // Avoid naming the very file we want discovery to reject in the real tree.
  const forgotten = 'tests/prune/forgotten' + '.sh';
  const files = {
    'packages/compiler/test/reach.test.mjs': readFileSync(new URL('../../packages/compiler/test/e2e-subtle-reach.test.mjs', import.meta.url), 'utf8'),
    [forgotten]: 'exit 1',
    'packages/a/test/run.test.mjs': readFileSync(new URL('../../packages/std/test/program-cases.test.mjs', import.meta.url), 'utf8'),
    'packages/a/test/cases/loaded.mjs': '',
    'packages/a/test/cases/unloaded.sh': 'exit 1',
  };
  for (const [path, text] of Object.entries(files)) write(dir.path, path, text);
  assert.deepEqual(strayTests(dir.path, Object.keys(files)), ['packages/a/test/cases/unloaded.sh', forgotten]);
});

test('a script in a test directory that nothing runs is an error', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  const files = {
    'packages/a/test/run.test.mjs': 'import "./support/used.mjs";\n// see lost.mjs\nspawn(join(here, "native/twice.mjs"));\nfor (const n of ["by-name"]) run(`${n}.mjs`);\ncpSync(join(here, "whole"), dir); build("main.ts");\n',
    'packages/a/test/support/used.mjs': '',
    'packages/a/test/by-name.mjs': '',
    'packages/a/test/native/twice.mjs': '',
    'packages/a/test/web/twice.mjs': '', // the other one is named
    "packages/a/test/whole/main.ts": "", // copied with its directory
    "packages/a/test/other/main.ts": "",
    'packages/a/test/lost.mjs': 'usage("node lost.mjs");\n',
    'packages/a/test/lost.test.ts': '', // the plan takes *.test.mjs only
    'packages/a/test/fixtures/data.ts': '',
    'packages/a/README.md': 'node test/lost.mjs\n',
    'tests/probe/run.sh': '',
    'tests/probe/forgotten.mjs': '',
    'tools/main.mjs': 'run(); // forgotten.mjs',
    'package.json': '{"scripts":{"probe":"bash tests/probe/run.sh"}}',
  };
  for (const [path, text] of Object.entries(files)) write(dir.path, path, text);
  const tree = Object.keys(files), lost = ['packages/a/test/lost.mjs', 'packages/a/test/lost.test.ts', "packages/a/test/other/main.ts", 'packages/a/test/web/twice.mjs', 'tests/probe/forgotten.mjs'];
  assert.deepEqual(strayTests(dir.path, tree), lost);
  assert.throws(() => checkStrayTests(dir.path, tree, {}), /lost\.mjs: nothing runs this script/);
  checkStrayTests(dir.path, tree, { 'by hand': lost });
  assert.throws(() => checkStrayTests(dir.path, tree, { 'by hand': [...lost, 'packages/a/test/gone.mjs', 'tests/probe/run.sh'] }), /gone\.mjs: .*it is gone\n.*run\.sh: .*code names it/);
});

test('a --tier without its value is a usage error, not the lightest tier', () => {
  const run = () => execFileSync(process.execPath, ['--no-warnings', join(import.meta.dirname, '../gates.mjs'), '--explain', '--tier'], { stdio: 'pipe' });
  assert.throws(run, e => e.status === 2);
});

test('a linux-real step whose test files are gone is a failed row', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-'));
  write(dir.path, 'tests/linux-env/real.mjs', readFileSync(join(import.meta.dirname, '../../tests/linux-env/real.mjs'), 'utf8'));
  assert.throws(() => execFileSync(process.execPath, [join(dir.path, 'tests/linux-env/real.mjs'), 'bluetooth'], { stdio: 'pipe' }),
    e => /\| bluetooth \| \(no test file\) \| fail \|/.test(e.stdout));
});

test('fuzz-mir: more than one program in a hundred outside the subset is red, however many others agreed', () => {
  assert.equal(red({ programs: 2000, ok: 1, subset: 1999 }, []), true);
  assert.equal(red({ programs: 2000, ok: 1980, subset: 20 }, []), false);
  // Whole-program oracle comparison (no per-line mixing, exact 1-based line on prefix truncation)
  assert.equal(outputMismatch('a\nb\n', 'a\nb\n', 'x\ny\n'), null);
  assert.equal(outputMismatch('x\ny\n', 'a\nb\n', 'x\ny\n'), null);
  assert.deepEqual(outputMismatch('a\ny\n', 'a\nb\n', 'x\ny\n'), { line: 2, actual: 'y', expected: 'b' });
  assert.deepEqual(outputMismatch('a', 'a\nb', null), { line: 2, actual: undefined, expected: 'b' });
});

test('gates.mjs wires missingLake, ensureShardsIfNeeded and lapis-ir-audit --escape', () => {
  const gates = readFileSync(new URL('../gates.mjs', import.meta.url), 'utf8');
  assert.match(gates, /function compareTyps\(\)\s*\{\s*const skip = missingLake\("compare-typs"\);/);
  assert.match(gates, /missingLake\("guard-admission"\)\s*\?\?\s*run\("guard-admission"/);
  assert.match(gates, /tools\/lapis\/lapis-ir-audit\.mjs"\),\s*"--escape",\s*"--check"/);
  assert.match(gates, /ensureShardsIfNeeded\(\)\s*\?\?\s*run\("internal-system"/);
});

test('tracked includes non-ignored untracked files under the source roots and nodePlan rejects stray .test.ts files', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'gate-untracked-'));
  write(dir.path, '.gitignore', 'packages/p/ignored.test.mjs\n');
  write(dir.path, 'packages/p/package.json', '{"name":"p"}');
  write(dir.path, 'packages/p/test/committed.test.mjs', '');
  execFileSync('git', ['init', '-q'], { cwd: dir.path });
  execFileSync('git', ['add', '.gitignore', 'packages/p/package.json', 'packages/p/test/committed.test.mjs'], { cwd: dir.path });

  // Untracked files under the source roots vs ignored / outside roots
  write(dir.path, 'packages/p/test/fresh.test.mjs', '');
  write(dir.path, 'tools/test/fresh-tool.test.mjs', '');
  write(dir.path, 'crates/c/src/lib.rs', '');
  write(dir.path, 'formal/New.lean', '');
  write(dir.path, 'packages/p/ignored.test.mjs', '');
  write(dir.path, 'scratch-root-temp/skip.test.mjs', '');

  const files = tracked(dir.path);
  for (const expected of [
    'packages/p/test/committed.test.mjs',
    'packages/p/test/fresh.test.mjs',
    'tools/test/fresh-tool.test.mjs',
    'crates/c/src/lib.rs',
    'formal/New.lean',
  ]) {
    assert.ok(files.includes(expected), `missing ${expected} in ${files}`);
  }
  assert.ok(!files.includes('packages/p/ignored.test.mjs'));
  assert.ok(!files.includes('scratch-root-temp/skip.test.mjs'));

  const realRoot = join(import.meta.dirname, '../..');
  const realTree = tracked(realRoot);
  assert.throws(
    () => nodePlan(realRoot, [...realTree, 'packages/compiler/test/accidental.test.ts']),
    /must use \.test\.mjs.*accidental\.test\.ts/,
  );
  assert.throws(
    () => nodePlan(realRoot, [...realTree, 'tools/test/accidental.test.ts']),
    /must use \.test\.mjs.*accidental\.test\.ts/,
  );
});

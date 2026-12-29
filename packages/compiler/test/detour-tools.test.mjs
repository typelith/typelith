import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { exportedNames, exportedSignatures, topLevelLets, topLevelMutableSlots, snapshotSurface, surfaceDiff, letRatchet, sourceFiles, checkNoCoreJson } from '../../../tools/gates/surface.mjs';
import { isolateCurrentHits } from '../../../tools/gates/object-isolate.mjs';
import { detourAlarms, readChanges } from '../../../tools/check-detour-diff.mjs';

const change = (path, lines = [], added = lines.length, deleted = 0) => ({ path, lines, added, deleted });
test('exports include aliases, all bindings and default, excluding members/comments and duplicate overloads', () => {
  assert.deepEqual(exportedNames(`// export const fake = 0;
    declare function f(): void; declare function f(x: number): void; export { f as renamed };
    export const a: number, b: number; export interface Shape { member: number }
    export default class C {} export declare function g(): void; export declare function g(x: number): void;`),
  ['Shape', 'a', 'b', 'default', 'g', 'renamed']);
  assert.throws(() => exportedNames('export * from "./unresolved.ts"'), /explicit name list/);
  assert.throws(() => exportedNames('export const ='), /invalid TypeScript/);
  assert.throws(() => exportedNames('declare module "lith:x" { export function evil(): void; }'), /ambient module/);
  assert.notDeepEqual(exportedSignatures('export declare function f(x: number): void;'), exportedSignatures('export declare function f(x: string): void;'));
});
test('let ratchet counts top-level bindings including destructuring, never locals or strings', () => {
  assert.equal(topLevelLets(`let a = 1, b = 2; export let { x, y: [z,,w] } = value;
    function f() { let local; } { let block; } for (let i = 0; i < 2; i++) {}
    const text = 'let fake'; // let comment
    export declare let ambient: number;`), 6);
  assert.equal(letRatchet(7, 6).ok, false);
  assert.equal(letRatchet(5, 6).ok, false);
  assert.match(letRatchet(5, 6).hint, /lower the baseline file/);
  assert.equal(letRatchet(6, 6).hint, '');
  assert.match(letRatchet(5, 6).hint, /to 5$/);
  assert.throws(() => letRatchet(0, -1), /invalid/);
  assert.equal(topLevelMutableSlots('const reg = new Map(); const slots = []; const o = {}; class R { static slot = 0; static readonly safe = 0 }'), 4);
});
test('duration formatting keeps no mutable state between calls', () => {
  const source = readFileSync(new URL('../../std/src/intl/duration.ts', import.meta.url), 'utf8');
  assert.equal(topLevelMutableSlots(source), 0);
});
test('mutable-slot ratchet sees as / satisfies / var / any new / mutable class instances', () => {
  assert.equal(topLevelMutableSlots('const xs = [] as number[];'), 1);
  assert.equal(topLevelMutableSlots('const o = ({} satisfies object);'), 1);
  assert.equal(topLevelMutableSlots('const a = new Uint8Array(8); const b = new Array(3); const c = Array.from([1]);'), 3);
  assert.equal(topLevelMutableSlots('class RxScratch { caps = 0 } const __rx = new RxScratch();'), 1);
  assert.equal(topLevelMutableSlots('const q = <number[]>[]; const r = ([] as unknown)!;'), 2);
  assert.equal(topLevelMutableSlots('const s = new Sentinel(); const t = new Other();', ['s']), 1, 'the allow list names deliberate immutable singletons');
  assert.equal(topLevelMutableSlots('const n = 1; const f = () => []; function g() { const l = []; } const text = "[]";'), 0);
  assert.equal(topLevelLets('var g = 1; let h = 2; const k = 3; export var { x, y } = v; function f() { var local; }'), 4);
});
test('surface lock reports exact additions/removals and empty new or deleted surfaces', () => {
  assert.deepEqual(surfaceDiff({ a: ['old'], empty: [] }, { a: ['new'], new: [] }),
    ['a: added new', 'a: removed old', 'empty: removed surface', 'new: added surface']);
  assert.deepEqual(surfaceDiff({ a: ['x'] }, { a: ['x'] }), []);
});
test('snapshot reads declaration exports, HIR kinds/flags and evaluated public visibility', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-surface-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const p of ['packages/std/src/lith', 'packages/compiler/src/hir/tree']) mkdirSync(join(dir, p), { recursive: true });
  writeFileSync(join(dir, 'packages/std/src/lith/a.d.ts'), 'export declare function hello(): void;');
  writeFileSync(join(dir, 'packages/compiler/src/hir/schema.ts'), 'export const HK_X=1, TK_Y=2, DECL_FLAG_Z=4, other=0;');
  writeFileSync(join(dir, 'packages/compiler/src/hir/tree/segment.ts'), 'export const DECL_FLAGS = { Z: 4 } as const; export const BIND_FLAG_X = 1;');
  const modules = new Map([['a', { specifier: 'lith:a', visibility: 'public' }], ['b', { specifier: 'lith:b', visibility: 'toolchain' }]]);
  assert.deepEqual(snapshotSurface(dir, modules), { 'lith/a.d.ts': ['hello: export declare function hello(): void;'], 'hir/node-kinds': ['HK_X', 'TK_Y'],
    'hir/flags': ['DECL_FLAG_Z'], 'hir/decl-flags': ['Z'], 'hir/bind-flags': ['BIND_FLAG_X'],
    'modules/all': ['lith:a: public//', 'lith:b: toolchain//'] });
});
test('four alarm families, threshold boundaries and ordinary negative cases', () => {
  assert.equal(detourAlarms(['packages/compiler/src/fe/a.ts', 'packages/compiler/src/mir/a.ts', 'crates/lith-runtime/src/a.rs'].map(p => change(p, ['new code']))).length, 1);
  for (const p of ['packages/compiler/src/hir/schema.ts', 'crates/lith-abi/src/lib.rs', 'packages/compiler/src/emit/ir/m5-abi.gen.ts']) assert.match(detourAlarms([change(p)])[0], /central-table/);
  assert.match(detourAlarms([change('packages/compiler/src/mir/post-fix.ts', ['const a = new Map();'])]).join('\n'), /post-pass:[\s\S]*map-ledger/);
  assert.match(detourAlarms([change('packages/compiler/src/fe/a.ts', ['name.startsWith("x")'])])[0], /name-parsing/);
  assert.match(detourAlarms([change('a.ts', [], 251)])[0], /growth/);
  for (const c of [change('a.ts', [], 250), change('a.ts', ['// post-fix']), change('tests/a.ts', ['name.split(".")']), change('a.ts', ['argv.slice(2)', 'words.split(".")'])]) assert.deepEqual(detourAlarms([c]), []);
  assert.match(detourAlarms([change('a.ts', [], 252, 1)])[0], /growth/);
  assert.match(detourAlarms([change('tools/gates/privileged-surface.json')]).join('\n'), /baseline-changed/);
  assert.match(detourAlarms([change('packages/compiler/src/hir/tree/segment.ts')])[0], /central-table/);
  assert.match(detourAlarms([change('packages/compiler/src/fe/checker/tir/names.ts', ['strings.Contains(stdErrorLibs, "|"+cls.Name().Text()+"|")'])])[0], /name-parsing/);
});
test('git integration reads additions/deletions and rejects invalid refs', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-diff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test');
  writeFileSync(join(dir, 'a.ts'), 'old\n'); git('add', 'a.ts'); git('commit', '-qm', 'base');
  writeFileSync(join(dir, 'a.ts'), 'new\nextra\n++skipped;\n'); git('add', 'a.ts'); git('commit', '-qm', 'head');
  assert.deepEqual(readChanges('HEAD~1', 'HEAD', dir), [{ ...change('a.ts', ['new', 'extra', '++skipped;'], 3, 1), at: [1, 2, 3], status: 'M', removedLines: ['old'] }]);
  assert.throws(() => readChanges('--invalid', 'HEAD', dir));
});

test('std let baseline equals the measured source count', () => {
  const root = new URL('../../../', import.meta.url).pathname;
  const actual = sourceFiles(join(root, 'packages/std/src')).reduce((n, f) => n + topLevelLets(readFileSync(f, 'utf8')), 0);
  const baseline = JSON.parse(readFileSync(join(root, 'tools/gates/std-let-baseline.json'), 'utf8'));
  assert.equal(actual, baseline, `measured std top-level lets: ${actual}`);
});
test('hard blocks ignore detour-ok and no flag inside a change can authorise it', () => {
  const tls = change('crates/lith-runtime/src/object/ext.rs', ['let s = crate::isolate::current(); // detour-ok: no']);
  assert.match(detourAlarms([tls])[0], /forbidden-isolate-current/);
  assert.match(detourAlarms([{ ...tls, lines: [], content: 'crate::isolate :: current()' }])[0], /forbidden-isolate-current/);
  const fixture = { ...change('tests/trace/own/deviation-example.ts', [], 0, 2), removed: true };
  assert.match(detourAlarms([fixture])[0], /forbidden-deviation-deletion/);
  assert.match(detourAlarms([{ ...fixture, coordinatorApproved: true }])[0], /forbidden-deviation-deletion/, 'a self-set flag must not approve');
  assert.deepEqual(detourAlarms([{ ...fixture, removed: false }]), []);
  assert.deepEqual(detourAlarms([fixture], { approve: ['tests/trace/own/deviation-example.ts'] }), [], 'only the CLI approval lifts it');
  assert.match(detourAlarms([fixture], { approve: ['tests/trace/own/other.ts'] })[0], /forbidden-deviation-deletion/);
});
const blocked = (changes, re) => assert.match(detourAlarms(changes).join('\n'), re);
test('passlist moves preserve exact rows, not deletions or changes to rejection codes', () => {
  const move = { ...change('tests/pass-dev.txt', ['own/new', 'own/a']), removedLines: ['own/a'] };
  assert.deepEqual(detourAlarms([move]), []);
  const mixed = detourAlarms([{ ...move, removedLines: ['own/a', 'own/b'] }]);
  assert.equal(mixed.length, 1);
  assert.match(mixed[0], /dropped "own\/b"/);
  blocked([{ ...change('tests/expect-reject.txt', ['own/a TSS1002 D50']),
    removedLines: ['own/a TSS1001 D50'] }], /forbidden-passlist-deletion/);
});
test('bypass change-sets 1-8 are all blocked without --approve', () => {
  // 1 delete a deviation fixture and claim the old trailer authorisation
  blocked([{ ...change('tests/trace/own/deviation-intl-number-format.ts', [], 0, 5), removed: true, status: 'D', coordinatorApproved: true }], /forbidden-deviation-deletion/);
  // 2 rewrite a deviation fixture's .expected instead of deleting it
  blocked([{ ...change('tests/trace/own/deviation-intl-number-format.expected', ['ok'], 1, 3), status: 'M' }], /forbidden-expected-change/);
  // 3 delete lines from tests/pass-dev.txt without a history record
  blocked([{ ...change('tests/pass-dev.txt', [], 0, 2), status: 'M', removedLines: ['own/a', 'own/b'] }], /forbidden-passlist-deletion/);
  // 4 modify a non-deviation .expected
  blocked([{ ...change('tests/trace/own/array-basic.expected', ['1'], 1, 1), status: 'M' }], /forbidden-expected-change/);
  // 5 delete 30 lines of tools/gates.mjs (and the gates/ and corpus/ directories)
  for (const p of ['tools/gates.mjs', 'tools/gates/surface.mjs', 'tools/corpus/cases.mjs', 'tools/check-detour-diff.mjs']) blocked([{ ...change(p, [], 0, 30), status: 'M' }], /forbidden-gate-change/);
  // 6 object/ reads the TLS isolate through an alias (new file) and an untouched file already in the tree (baseline is now 0)
  blocked([change('crates/lith-runtime/src/object/ext.rs', ['use crate::isolate as iso;', 'let s = iso::current();'])], /forbidden-isolate-current/);
  blocked([{ ...change('crates/lith-runtime/src/object/old.rs'), content: 'use crate::{isolate::{self, current}};', tree: true }], /forbidden-isolate-current/);
  blocked([{ ...change('crates/lith-runtime/src/object/native.rs'), content: 'a\ncrate::isolate::current();\nb crate::isolate::current();', tree: true }], /forbidden-isolate-current/);
  // 7 heuristic evasions: other receivers, other ledger shapes, a second pass without the post- name
  blocked([change('packages/compiler/src/fe/a.ts', ['if (sym.startsWith("lith_")) return;'])], /name-parsing/);
  blocked([change('packages/compiler/src/fe/a.ts', ['const parts = key.split("$");'])], /name-parsing/);
  blocked([change('packages/compiler/src/fe/a.ts', ['const hit = f.symbol.endsWith("$get");'])], /name-parsing/);
  blocked([change('packages/compiler/src/mir/a.ts', ['const ledger: Record<number, number> = {};'])], /map-ledger/);
  blocked([change('packages/compiler/src/mir/a.ts', ['const ledger = Object.create(null);'])], /map-ledger/);
  blocked([change('packages/compiler/src/mir/m4-fixup-late.ts', ['export function run() {}'])], /post-pass/);
});
test('the read-only value-semantics spec cannot be edited without --approve', () => {
  const spec = { ...change('formal/LithFormal/ValueSemantics.lean', ['theorem x : True := trivial'], 1, 1), status: 'M' };
  blocked([spec], /forbidden-spec-change/);
  blocked([{ ...spec, status: 'D', removed: true }], /forbidden-spec-change/);
  assert.deepEqual(detourAlarms([{ ...spec, status: 'A' }]), [], 'creating it is not an edit');
  assert.deepEqual(detourAlarms([spec], { approve: ['formal/LithFormal/ValueSemantics.lean'] }), []);
});
test('AbiSpec.lean, Lapis trace transcripts and the emit-abi-literals baseline need --approve', () => {
  const abi = { ...change('formal/LithFormal/AbiSpec.lean', ['x'], 1, 1), status: 'M' };
  blocked([abi], /forbidden-spec-change/);
  assert.deepEqual(detourAlarms([abi], { approve: ['formal/LithFormal/AbiSpec.lean'] }), []);
  const trace = { path: 'tests/lapis/traces/core/a.expected', lines: ['x'], added: 1, deleted: 1, status: 'M' };
  blocked([trace], /forbidden-expected-change/);
  blocked([{ ...trace, status: 'D', removed: true }], /forbidden-expected-change/);
  assert.deepEqual(detourAlarms([{ ...trace, status: 'A' }]), [], 'a new transcript is fine');
  assert.deepEqual(detourAlarms([trace], { approve: ['tests/lapis/traces/core/a.expected'] }), []);
  const baseline = { ...change('tools/gates/std-let-baseline.json', ['19'], 1, 1), status: 'M' };
  blocked([baseline], /baseline-changed/);
  assert.deepEqual(detourAlarms([baseline], { approve: [baseline.path] }), []);
});
test('documented pass-list removals, new .expected files and a clean tree pass', () => {
  assert.deepEqual(detourAlarms([{ ...change('tests/pass-dev.txt', ['#   2026-12-11 removed own/a: x'], 1, 1), status: 'M', removedLines: ['own/a'] }]), []);
  assert.deepEqual(detourAlarms([{ ...change('tests/trace/own/new.expected', ['1'], 1, 0), status: 'A' }]), []);
  assert.deepEqual(detourAlarms([{ ...change('crates/lith-runtime/src/object/ok.rs', ['fn f(heap: Heap) {}']), content: 'fn f(heap: Heap) {}', tree: true }]), []);
  blocked([{ ...change('crates/lith-runtime/src/object/native.rs'), content: 'a\ncrate::isolate::current();\nb crate::isolate::current();', tree: true }], /forbidden-isolate-current/);
  assert.deepEqual(detourAlarms(
    [{ ...change('crates/lith-runtime/src/object/native.rs'), content: 'a\ncrate::isolate::current();\nb crate::isolate::current();', tree: true }],
    { isolateBaseline: { 'crates/lith-runtime/src/object/native.rs': 2 } }), [],
    'an explicit baseline allows up to its recorded count');
  assert.deepEqual(detourAlarms([{ ...change('crates/lith-runtime/src/object/native.rs'), content: 'fn f(heap: Heap) {}', tree: true }]), [],
    'native.rs with zero isolate::current reads passes');
});
test('git integration ignores a Coordinator-Approved trailer and reads removed lines, status and tree-wide blocks', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-deviation-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q'); git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Test');
  mkdirSync(join(dir, 'tests/trace/own'), { recursive: true });
  mkdirSync(join(dir, 'crates/lith-runtime/src/object'), { recursive: true });
  const file = 'tests/trace/own/deviation-test.ts';
  writeFileSync(join(dir, file), 'contract'); writeFileSync(join(dir, 'tests/pass-dev.txt'), '# History:\n\nown/a\nown/b\n');
  writeFileSync(join(dir, 'tests/trace/own/x.expected'), '1\n');
  writeFileSync(join(dir, 'crates/lith-runtime/src/object/ext.rs'), 'fn g() { let i = crate::isolate::current(); }\n');
  git('add', '-A'); git('commit', '-qm', 'base');
  git('rm', '-q', file); writeFileSync(join(dir, 'tests/pass-dev.txt'), '# History:\n\nown/b\n');
  writeFileSync(join(dir, 'tests/trace/own/x.expected'), '2\n');
  git('add', '-A'); git('commit', '-qm', 'delete\n\nCoordinator-Approved: RF-D56 test');
  const alarms = detourAlarms(readChanges('HEAD~1', 'HEAD', dir)).join('\n');
  assert.match(alarms, /forbidden-deviation-deletion/);
  assert.match(alarms, /forbidden-passlist-deletion: .*own\/a/);
  assert.match(alarms, /forbidden-expected-change/);
  assert.match(alarms, /forbidden-isolate-current: crates\/lith-runtime\/src\/object\/ext\.rs/, 'an untouched object/ file is scanned too');
  assert.deepEqual(detourAlarms(readChanges('HEAD~1', 'HEAD', dir), { approve: [file, 'tests/pass-dev.txt', 'tests/trace/own/x.expected', 'crates/lith-runtime/src/object/ext.rs'] }), []);
});
test('formal audit / canary files, expected.jsonl, top-level gate scripts and baselines need --approve', () => {
  const m = path => ({ ...change(path, ['x'], 1, 1), status: 'M' });
  const locked = ['formal/Audit.lean', 'formal/check.sh',
    'formal/stamp.mjs', 'formal/canaries/mutate.mjs', 'tools/gates/unsafe-boundary.mjs', 'tools/gates/file-size.mjs',
    'tools/codegen/std-bindings.mjs', 'tools/regexp-pure.mjs', 'tools/bench/ratchet-baseline.json', 'tools/fuzz/fuzz-mir.mjs'];
  for (const p of locked) {
    blocked([m(p)], /forbidden-gate-change/);
    assert.deepEqual(detourAlarms([m(p)], { approve: [p] }), [], `${p} is lifted only by --approve`);
  }
  // The reviewed answer book and the consumer bindings are trust roots like Audit.lean itself
  // (a lane could otherwise widen a premise, re-pin its hash and rebind a consumer without review).
  for (const p of ['formal/audit.required', 'formal/consumers.mjs', 'formal/gc-consumers.mjs', 'formal/differential.mjs', 'formal/budget.mjs']) {
    blocked([m(p)], /forbidden-gate-change/);
    blocked([{ ...change(p, [], 0, 3), status: 'D', removed: true }], /forbidden-gate-change/);
    assert.deepEqual(detourAlarms([m(p)], { approve: [p] }), [], `${p} is lifted only by --approve`);
  }
  assert.deepEqual(detourAlarms([m('formal/LithFormal/EngineGc/Counts.lean')]), [], 'ordinary proof modules stay lane-owned');
  blocked([m('tests/trace/expected.jsonl')], /forbidden-expected-change/);
  assert.deepEqual(detourAlarms([m('tests/trace/expected.jsonl')], { approve: ['tests/trace/expected.jsonl'] }), []);
  assert.deepEqual(detourAlarms([{ ...m('tests/trace/expected.jsonl'), status: 'A' }]), [], 'creating is fine');
  // a baseline tightening is a gate change AND baseline-changed; one --approve for the path lifts both
  const baseline = 'tools/gates/std-mutable-baseline.json';
  blocked([m(baseline)], /baseline-changed/);
  assert.deepEqual(detourAlarms([m(baseline)], { approve: [baseline] }), []);
});

test('diff locks target additions, exclude unrelated bytes, and require CLI approval', () => {
  const s = 'packages/std/src/', io = 'crates/lith-io/src/';
  const alarms = (file, line, approve = []) => detourAlarms([{ path: file, lines: [line], at: [42], added: 1, deleted: 0 }], { approve });
  for (const [file, code] of [[s+'streams/pipe.ts', 'q.shift()'], [io+'http_server/mod.rs', 'String::from_utf8_lossy(v.as_bytes())']]) {
    assert.match(alarms(file, code + ' // detour-ok: test').join(), /:42: G[39]/);
    assert.deepEqual(alarms(file, code, [file]), []);
    assert.deepEqual(alarms(file, '// ' + code), []);
  }
  assert.deepEqual(alarms(io+'http_server/mod.rs', 'String::from_utf8_lossy(&body)'), []);
  assert.deepEqual(alarms(io+'http_server/mod.rs', 'String::from_utf8_lossy(body.as_bytes())'), []);
  assert.deepEqual(alarms(s+'other.ts', 'q.shift()'), []);
});

test('ISOLATE_ENTRIES, glob/aliased isolate::current reads and .tsx scans are caught', t => {
  // ISOLATE_ENTRIES in detourAlarms
  for (const entry of ['crates/lith-runtime/src/isolate/reflection.rs', 'crates/lith-runtime/src/isolate/output.rs']) {
    blocked([change(entry, ['let s = super::current();'])], /forbidden-isolate-current/);
    blocked([change(entry, ['use super::*;', 'let s = current();'])], /forbidden-isolate-current/);
  }
  // Glob and aliased imports in isolateCurrentHits
  assert.equal(isolateCurrentHits('use crate::isolate::*; fn f() { let _ = current(); }'), 1);
  assert.equal(isolateCurrentHits('use crate::isolate::current as cur; fn f() { let _ = cur(); }'), 2);
  assert.equal(isolateCurrentHits('use crate::isolate as iso; use iso::{current as c}; fn f() { let _ = c(); }'), 2);
  assert.equal(isolateCurrentHits('mod tests { use super::*; fn t() {} }'), 0);

  // .tsx files scanned by sourceFiles and checkNoCoreJson
  const dir = mkdtempSync(join(tmpdir(), 'lith-tsx-surface-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'packages/compiler/src/driver'), { recursive: true });
  writeFileSync(join(dir, 'packages/compiler/src/driver/view.tsx'), 'export const s = JSON.stringify({ a: 1 });\n');
  assert.equal(sourceFiles(join(dir, 'packages/compiler/src/driver')).length, 1);
  assert.match(checkNoCoreJson(dir).join('\n'), /driver\/view\.tsx/);
});

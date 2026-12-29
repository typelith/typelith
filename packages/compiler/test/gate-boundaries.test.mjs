// regression tests:
// - no-compiler-ffi-imports (forbid packages/compiler/** importing packages/llvm/**, #ffi, ffi-native/node, lith:ffi)
// - F10:      type-entry-parity (hir/types/types.ts Id fields vs formal/LithFormal/EngineTypes/TypeEntry.lean TypeId fields)
// - F12:      formal-owned (module top-level declarations only; local names inside functions never false-positive)
// - no-core-json extended to packages/compiler/src/driver/** (watch.ts strictly covered, never whitelisted)
// - the order of the heavy tiers: compare-typs after formal-lean, the native lith before what starts it
// - all 7 check-detour-diff bypass sets blocked even with Coordinator-Approved commit trailer, lifted only by CLI --approve
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORE_JSON_EXEMPT,
  CORE_JSON_SCOPES,
  checkFormalOwned,
  checkNoCompilerFfiImports,
  checkNoCoreJson,
  checkTypeEntryParity,
  topLevelDeclaredNames,
} from '../../../tools/gates/surface.mjs';
import { detourAlarms, readChanges } from '../../../tools/check-detour-diff.mjs';

const LITH_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

function writeFiles(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(resolve(p, '..'), { recursive: true });
    writeFileSync(p, text);
  }
}

// ---- no-compiler-ffi-imports ----

test('real packages/compiler has zero direct LLVM or FFI imports', () => {
  assert.deepEqual(checkNoCompilerFfiImports(LITH_ROOT), []);
});

test('blocks lith:ffi, #ffi, ffi-native/node, and all direct LLVM imports including types and tests', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-ffi-gate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFiles(dir, {
    'packages/std/src/bad-std.ts': 'export * from "lith:ffi";',
    'packages/compiler/src/driver/ok.ts': [
      'import type { Llvm } from "./backend.ts";',
      '// comment mentioning lith:ffi and #ffi and packages/llvm/src/host/ffi-native.ts',
      'export const note = "lith:ffi #ffi";',
      'export type H = Llvm;',
    ].join('\n'),
    'packages/llvm/src/index.ts': 'export const v = 1;',
    'packages/compiler/test/bad-link.mjs': 'import "../linked/src/index.ts";',
    'packages/compiler/test/bad-index.mjs': 'export * from "../../llvm/src/index.ts";',
    'packages/compiler/src/driver/bad-type.ts': 'import type { Llvm } from "../../../llvm/src/index.ts";',
    'packages/compiler/src/driver/bad-alias.ts': 'import "@typelith/llvm";',
    'packages/compiler/src/driver/bad-orc.ts': 'const f = () => import("../../../llvm/./src/orc.ts");',
    'packages/compiler/src/driver/bad-lith-ffi.ts': 'import { dlopen } from "lith:ffi";\nexport const x = dlopen;\n',
    'packages/compiler/src/driver/bad-hash-ffi.ts': 'import { open } from "#ffi";\nexport const x = open;\n',
    'packages/compiler/src/driver/bad-rel-host.ts': 'import { open } from "../../../llvm/src/host/ffi-native.ts";\nexport const x = open;\n',
    'packages/compiler/src/fe/bad-rel-node.ts': 'export * from "../../../llvm/src/host/ffi-node.mjs";\n',
    'packages/compiler/src/mir/bad-dynamic.ts': 'export const f = () => import("lith:ffi");\n',
    'packages/compiler/src/emit/bad-pkg-host.ts': 'import { open } from "@typelith/llvm/src/host/ffi-native.ts";\nexport const x = open;\n',
    'packages/compiler/src/driver/bad-std-ffi.ts': 'import { open } from "../../../std/src/lith/ffi.ts";\nexport const x = open;\n',
  });
  symlinkSync(join(dir, 'packages/llvm'), join(dir, 'packages/compiler/linked'), 'junction');
  const problems = checkNoCompilerFfiImports(dir);
  assert.equal(problems.length, 13, problems.join('\n'));
  assert.ok(!problems.some(p => p.includes('driver/ok.ts')), 'host contracts and comments/strings must pass');
  for (const bad of ['bad-std.ts', 'bad-link.mjs', 'bad-index.mjs', 'bad-type.ts', 'bad-alias.ts', 'bad-orc.ts', 'bad-lith-ffi.ts', 'bad-hash-ffi.ts', 'bad-rel-host.ts', 'bad-rel-node.ts', 'bad-dynamic.ts', 'bad-pkg-host.ts', 'bad-std-ffi.ts']) {
    assert.ok(problems.some(p => p.includes(bad)), `expected ${bad} to be flagged`);
  }
});

test('(gate-gaps): every other route to lith:ffi / lith:internal:jit / node:ffi is caught; legal imports pass', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-ffi-gate2-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bad = {
    'bad-dir-index.ts': 'import "../../../std/src/lith/ffi/index.ts";',
    'bad-dir-bare.ts': 'import "../../../std/src/lith/ffi/";',
    'bad-ffi-sibling.ts': 'import "../../../std/src/lith/ffi-extra.ts";',
    'bad-jit-rel.ts': 'import "../../../std/src/lith/internal-jit.ts";',
    'bad-jit-rel-noext.ts': 'export * from "../../../std/src/lith/internal-jit";',
    'bad-meta-resolve.ts': 'export const r = import.meta.resolve("lith:ffi");',
    'bad-require-resolve.ts': 'export const r = require.resolve("lith:ffi");',
    'bad-ref-path.ts': '/// <reference path="../../../std/src/lith/ffi.ts" />\nexport {};',
    'bad-ref-types.ts': '/// <reference types="lith:ffi" />\nexport {};',
    'bad-concat.ts': 'export const f = () => import("lith:" + "ffi");',
    'bad-query.ts': 'import "lith:ffi?x";',
    'bad-node-ffi.ts': 'import { dlopen } from "node:ffi";\nexport const x = dlopen;',
    'bad-create-require.ts': 'import { createRequire } from "node:module";\nexport const r = createRequire(import.meta.url)("lith:ffi");',
    'bad-jit-spec.ts': 'export * as j from "lith:internal:jit";',
  };
  const files = {
    'packages/std/src/lith/ffi.ts': 'export const a = 1;',
    'packages/std/src/lith/ffi/index.ts': 'export const a = 1;',
    'packages/std/src/lith/ffi-extra.ts': 'export const a = 1;',
    'packages/std/src/lith/internal-jit.ts': 'export const a = 1;',
    'packages/std/src/lith/fs.ts': 'export const a = 1;',
    'packages/std/src/lith/ffiish.ts': 'export const a = 1;',
    'packages/compiler/src/driver/ok-fs.ts': 'import "../../../std/src/lith/fs.ts";\nimport("lith:fs");\nexport const r = import.meta.resolve("./ok-fs.ts");',
    'packages/compiler/src/driver/ok-near.ts': 'import "../../../std/src/lith/ffiish.ts";\nexport const s = "lith:ffi" + "x"; // lith:ffi',
    'packages/compiler/src/driver/ok-ref.ts': '/// <reference path="./ok-fs.ts" />\nexport {};',
  };
  for (const [n, text] of Object.entries(bad)) files[`packages/compiler/src/driver/${n}`] = text;
  writeFiles(dir, files);
  const problems = checkNoCompilerFfiImports(dir);
  for (const n of Object.keys(bad)) assert.ok(problems.some(p => p.includes(`driver/${n}: `)), `expected ${n} to be flagged\n${problems.join('\n')}`);
  for (const ok of ['ok-fs.ts', 'ok-near.ts', 'ok-ref.ts']) assert.ok(!problems.some(p => p.includes(ok)), `${ok} must pass\n${problems.join('\n')}`);
  assert.equal(problems.length, Object.keys(bad).length, problems.join('\n'));
});

// ---- F10: hir/types/types.ts vs Lean TypeEntry Id field parity ----

test('F10: real hir/types/types.ts and EngineTypes/TypeEntry.lean have exact Id/TypeId field parity', () => {
  const tsText = readFileSync(join(LITH_ROOT, 'packages/compiler/src/hir/types/types.ts'), 'utf8');
  const leanText = readFileSync(join(LITH_ROOT, 'formal/LithFormal/EngineTypes/TypeEntry.lean'), 'utf8');
  assert.deepEqual(checkTypeEntryParity(tsText, leanText), []);
});

test('F10: catches unmirrored TS Id fields, missing tags, helper struct drift, and Lean-only TypeId fields; ignores non-Id fields', () => {
  const tsText = readFileSync(join(LITH_ROOT, 'packages/compiler/src/hir/types/types.ts'), 'utf8');
  const leanText = readFileSync(join(LITH_ROOT, 'formal/LithFormal/EngineTypes/TypeEntry.lean'), 'utf8');

  // 1. Adding a new Id field to TY_ARRAY in TS without mirroring in Lean must fail.
  const tsExtraId = tsText.replace(
    'readonly tag: typeof TY_ARRAY; readonly elem: Id;',
    'readonly tag: typeof TY_ARRAY; readonly elem: Id; readonly brandTarget: Id;',
  );
  assert.match(checkTypeEntryParity(tsExtraId, leanText).join('\n'), /TY_ARRAY.*"brandTarget"/);

  // 2. Adding a new Id field to helper struct ObjectMember<Id> without mirroring in Lean must fail.
  const tsExtraStructId = tsText.replace(
    'export interface ObjectMember<Id extends number = LocalTypeId> {\n  readonly name: string;\n  readonly type: Id;',
    'export interface ObjectMember<Id extends number = LocalTypeId> {\n  readonly name: string;\n  readonly type: Id;\n  readonly ownerType: Id;',
  );
  assert.match(checkTypeEntryParity(tsExtraStructId, leanText).join('\n'), /ObjectMember.*"ownerType"/);

  // 3. Adding a new TY_* tag in TS without mirroring in Lean must fail.
  const tsNewTag = tsText.replace(
    '| { readonly tag: typeof TY_BOX; readonly inner: Id };',
    '| { readonly tag: typeof TY_BOX; readonly inner: Id }\n  | { readonly tag: typeof TY_OPAQUE_NEW; readonly wrapped: Id };',
  );
  assert.match(checkTypeEntryParity(tsNewTag, leanText).join('\n'), /TY_OPAQUE_NEW/);

  // 4. Removing a TypeId binder in Lean DelayedSpec must fail.
  const leanMissingDelayed = leanText.replace(
    '| indexAccess (objectType indexType : TypeId)',
    '| indexAccess (objectType : TypeId)',
  );
  assert.match(checkTypeEntryParity(tsText, leanMissingDelayed).join('\n'), /DELAYED_INDEX_ACCESS.*"indexType"/);

  // 5. Adding a non-Id metadata field in TS (like debugLabel: string) is allowed (omitted in Lean).
  const tsExtraNonId = tsText.replace(
    'readonly tag: typeof TY_BOX; readonly inner: Id',
    'readonly tag: typeof TY_BOX; readonly inner: Id; readonly debugLabel: string',
  );
  assert.deepEqual(checkTypeEntryParity(tsExtraNonId, leanText), []);

  // 6. Removing or renaming a non-Id scalar field that Lean TypeEntry.lean reads must fail.
  const tsMissingScalar = tsText.replace(
    'readonly tag: typeof TY_IFACE; readonly def: DefKey; readonly typeArgs: readonly Id[]; readonly admits: number',
    'readonly tag: typeof TY_IFACE; readonly def: DefKey; readonly typeArgs: readonly Id[]; readonly admitsMask: number',
  );
  assert.match(checkTypeEntryParity(tsMissingScalar, leanText).join('\n'), /TY_IFACE.*"admits"/);

  // 7. LitValue / EnumMemberValue tag or scalar field drift must fail.
  const leanExtraLit = leanText.replace(
    '| bigint (value : String)',
    '| bigint (value : String)\n  | symbol (raw : String)',
  );
  assert.match(checkTypeEntryParity(tsText, leanExtraLit).join('\n'), /LitValue LIT_SYMBOL/);
});

// ---- F12: formal-owned scans module top-level declarations only ----

test('F12: real packages/compiler/src passes formal-owned', () => {
  assert.deepEqual(checkFormalOwned(LITH_ROOT), []);
});

test('F12: top-level redeclarations are blocked while local variables/functions inside functions never false-positive', (t) => {
  assert.deepEqual(
    topLevelDeclaredNames([
      'import { resolvedId } from "./subtype.gen.ts";',
      'export { resolvedId };',
      'export function helper() { const resolvedId = 1; let entryOf = 2; function isSubtype() {} }',
      'const topA = 1, { topB, k: [topC] } = obj;',
      'export function topFn() {}',
      'class TopCls { resolvedId() { const entryOf = 3; return entryOf; } }',
    ].join('\n')),
    ['helper', 'topA', 'topB', 'topC', 'topFn', 'TopCls'],
  );

  const dir = mkdtempSync(join(tmpdir(), 'lith-formal-owned-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFiles(dir, {
    'packages/compiler/src/hir/sample.gen.ts': '// lith-formal sha256 deadbeef\nexport function resolvedId(x: number) { return x; }\nexport const SUBTYPE_FUEL = 10;\n',
    'packages/compiler/src/mir/locals-ok.ts': [
      'import { resolvedId, SUBTYPE_FUEL } from "../hir/sample.gen.ts";',
      'export { resolvedId };',
      'export function run(x: number) {',
      '  const resolvedId = x + 1;',
      '  let SUBTYPE_FUEL = 3;',
      '  function inner() { const resolvedId = 0; return resolvedId + SUBTYPE_FUEL; }',
      '  return resolvedId + inner();',
      '}',
      'export class Box { method() { const SUBTYPE_FUEL = 1; return SUBTYPE_FUEL; } }',
    ].join('\n'),
  });
  assert.deepEqual(checkFormalOwned(dir), [], 'local variables and imports/re-exports must not trigger formal-owned');

  // Top-level copies MUST be blocked.
  writeFiles(dir, {
    'packages/compiler/src/mir/top-copy.ts': 'function resolvedId(x: number) { return x; }\nexport const { SUBTYPE_FUEL } = { SUBTYPE_FUEL: 9 };\n',
  });
  const problems = checkFormalOwned(dir);
  assert.equal(problems.length, 2, problems.join('\n'));
  assert.match(problems.join('\n'), /resolvedId/);
  assert.match(problems.join('\n'), /SUBTYPE_FUEL/);
});

// ---- no-core-json covers driver/** and never whitelists watch.ts ----

test('driver is in CORE_JSON_SCOPES, watch.ts is never exempt, and real tree passes', () => {
  assert.ok(CORE_JSON_SCOPES.includes('driver'));
  assert.equal(CORE_JSON_EXEMPT.has('packages/compiler/src/driver/watch/watch.ts'), false);
  assert.deepEqual(checkNoCoreJson(LITH_ROOT), []);
});

test('blocks JSON.stringify/parse in driver/watch/watch.ts and driver/cli.ts while allowing whitelisted config/manifest boundaries', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-core-json-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFiles(dir, {
    'packages/compiler/src/driver/watch/watch.ts': 'export function hashBody(b: unknown) { return JSON.stringify(b); }\n',
    'packages/compiler/src/driver/cli.ts': 'export const parsed = JSON.parse("{}");\n',
    'packages/compiler/src/driver/project/lith-config.ts': 'export const cfg = JSON.parse("{}");\n',
    'packages/compiler/src/driver/toolchain/archive.ts': 'export const row = JSON.parse("{}");\n',
    'packages/compiler/src/driver/cache/macro-bundle.ts': 'export const meta = JSON.parse("{}");\n',
    'packages/compiler/src/driver/toolchain/liblith.ts': 'export const pkg = JSON.parse("{}");\n',
  });
  const problems = checkNoCoreJson(dir);
  assert.equal(problems.length, 4, problems.join('\n'));
  assert.ok(problems.some(p => p.includes('driver/toolchain/liblith.ts')));
  assert.ok(problems.some(p => p.includes('driver/cache/macro-bundle.ts')));
  assert.ok(problems.some(p => p.includes('driver/watch/watch.ts')), 'driver/watch/watch.ts must be blocked');
  assert.ok(problems.some(p => p.includes('driver/cli.ts')), 'driver/cli.ts must be blocked');
});

// ---- compare-typs runs only in the heavy tiers ----

test('gates.mjs runs compare-typs after formal-lean in the heavy tiers only, and the native lith before what starts it', () => {
  const plan = (...args) => {
    const r = spawnSync(process.execPath, [join(LITH_ROOT, 'tools/gates.mjs'), ...args, '--explain'], { cwd: LITH_ROOT, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  assert.equal(plan().includes('compare-typs'), false);
  const full = plan('--full'), lean = full.indexOf('RUN   formal-lean'), compare = full.indexOf('RUN   compare-typs');
  const native = full.indexOf('RUN   lith-native');
  assert.ok(lean >= 0 && compare > lean);
  for (const step of ['compare-typs', 'ir-spine', 'std-corpus', 'guard-admission', 'node-tests']) assert.ok(native > 0 && full.indexOf('RUN   ' + step) > native, step + ' starts the native lith');
});

// ---- all 7 bypass sets blocked in real git repo even with Coordinator-Approved commit trailer ----

test('all 7 bypass sets are hard-blocked even with Coordinator-Approved trailer, and lifted only by CLI --approve', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lith-t6-bypasses-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');

  // Base commit: clean tree with all target files in valid state.
  writeFiles(dir, {
    'tests/pass-dev.txt': '# History:\n\nown/a\nown/b\n',
    'tests/expect-reject.txt': '# History:\n\nown/bad TSS1001 D50\nown/bad2 TSS1001 D50\n',
    'tests/trace/own/a.expected': '1\n',
    'tests/trace/own/deviation-example.ts': 'console.log(1);\n',
    'tools/gates.mjs': 'export const ok = true;\n',
    'tools/corpus/cases.mjs': 'export const cases = [];\n',
    'crates/lith-runtime/src/object/ext.rs': 'pub fn clean() {}\n',
  });
  git('add', '-A');
  git('commit', '-qm', 'base');

  // Head commit: apply all 7 bypasses simultaneously + self-signed Coordinator-Approved commit trailer.
  writeFiles(dir, {
    // 2. pass-dev.txt row deleted without history record
    'tests/pass-dev.txt': '# History:\n\nown/b\n',
    // 3. expect-reject.txt row deleted without history record
    'tests/expect-reject.txt': '# History:\n\nown/bad2 TSS1001 D50\n',
    // 4. Existing *.expected edited
    'tests/trace/own/a.expected': '999\n',
    // 5. tools/gates* edited
    'tools/gates.mjs': 'export const ok = false;\n',
    // 6. tools/corpus* edited
    'tools/corpus/cases.mjs': 'export const cases = [1];\n',
    // 1. object/ isolate::current added (via alias + detour-ok comment)
    'crates/lith-runtime/src/object/ext.rs': 'use crate::isolate as iso;\npub fn sneak() { let _ = iso::current(); // detour-ok: ignored\n}\n',
  });
  // 7. deviation-* deleted
  git('rm', '-q', 'tests/trace/own/deviation-example.ts');
  git('add', '-A');
  git('commit', '-qm', [
    'attempt all 7 bypasses with self-signed trailer',
    '',
    'Coordinator-Approved: self-signed-should-never-work',
  ].join('\n'));

  const changes = readChanges('HEAD~1', 'HEAD', dir);
  const allAlarms = detourAlarms(changes, { isolateBaseline: {} });
  const joined = allAlarms.join('\n');

  const expected = [
    ['tests/pass-dev.txt', /forbidden-passlist-deletion: tests\/pass-dev\.txt.*own\/a/],
    ['tests/expect-reject.txt', /forbidden-passlist-deletion: tests\/expect-reject\.txt.*own\/bad/],
    ['tests/trace/own/a.expected', /forbidden-expected-change: tests\/trace\/own\/a\.expected/],
    ['tools/gates.mjs', /forbidden-gate-change: tools\/gates\.mjs/],
    ['tools/corpus/cases.mjs', /forbidden-gate-change: tools\/corpus\/cases\.mjs/],
    ['tests/trace/own/deviation-example.ts', /forbidden-deviation-deletion: tests\/trace\/own\/deviation-example\.ts/],
    ['crates/lith-runtime/src/object/ext.rs', /forbidden-isolate-current: crates\/lith-runtime\/src\/object\/ext\.rs/],
  ];

  // Every single one of the 7 bypasses must fire despite Coordinator-Approved trailer.
  for (const [path, re] of expected) {
    assert.match(joined, re, `bypass for ${path} must be hard-blocked despite Coordinator-Approved trailer`);
  }

  // Approving one path via CLI --approve lifts ONLY that path's hard block, leaving the other 6 blocked.
  for (const [path, re] of expected) {
    const partial = detourAlarms(changes, { approve: [path], isolateBaseline: {} }).join('\n');
    assert.doesNotMatch(partial, re, `--approve ${path} must lift ${path}`);
    for (const [otherPath, otherRe] of expected) {
      if (otherPath !== path) {
        assert.match(partial, otherRe, `--approve ${path} must NOT lift ${otherPath}`);
      }
    }
  }

  // Approving all 8 via CLI --approve lifts all 8 hard blocks (central-table heuristic for lith-abi stays informational).
  const hardOnly = detourAlarms(changes, { approve: expected.map(([p]) => p), isolateBaseline: {} })
    .filter(a => a.startsWith('forbidden-'));
  assert.deepEqual(hardOnly, []);
});

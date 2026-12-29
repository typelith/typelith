import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { discoverCases } from '../../../tools/corpus/cases.mjs';
import { changedPaths, deviationTableFindings, nodeRun, nodeUncaught, partitionFindings, srcHash, staticFindings } from '../../../tools/corpus/reference.mjs';
import * as realShims from '../../../tools/corpus/shims.mjs';
import { passListHistory, undocumentedRemovals } from '../../../tools/corpus/passlist.mjs';
import { evaluateCorpusLists } from '../../../tools/corpus/expect-reject.mjs';

const shims = { LITH_NODE_MODULES: [] };
const trace = new URL('../../../tests/trace', import.meta.url).pathname;

function fixture(t, files, rows) {
  const dir = mkdtempSync(join(tmpdir(), 'lith-reference-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'suite.json'), '{"reference":"node"}');
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), text); }
  writeFileSync(join(dir, 'expected.jsonl'), [JSON.stringify({ env: {} }), ...rows.map(r => JSON.stringify(r))].join('\n') + '\n');
  return discoverCases(dir);
}

test('src hash follows relative imports and changes with them', t => {
  const cases = fixture(t, { 'a.ts': 'import "./b.ts";\n', 'b.ts': 'export {};\n' }, []);
  const a = cases.find(c => c.name === 'a').file;
  const before = srcHash(a, [], shims);
  writeFileSync(a.replace('a.ts', 'b.ts'), 'export const x = 1;\n');
  assert.notEqual(srcHash(a, [], shims), before);
});
// The manifest row does not say what a program prints, so an expectation edited alone shows only in the diff.
test('an expectation changed since the merge base is found, and a base git does not know is an error', t => {
  const root = mkdtempSync(join(tmpdir(), 'lith-reference-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: root, encoding: 'utf8' });
  const file = join(root, 'tests/trace/own/a.expected');
  mkdirSync(dirname(file), { recursive: true });
  git('init', '-q');
  for (const text of ['1\n', '2\n']) { writeFileSync(file, text); git('add', '-A'); git('commit', '-qm', text); }
  assert.deepEqual([...changedPaths('HEAD^', root)], [file]);
  // not committed yet: an edited expectation and a file git does not track
  const fresh = join(dirname(file), 'b.expected');
  writeFileSync(file, '3\n'); writeFileSync(fresh, 'x\n');
  assert.deepEqual([...changedPaths('HEAD', root)], [file, fresh]);
  assert.throws(() => changedPaths('no-such-base', root));
});
test('@deviation <=> "deviation": true both ways, with a number, and a stale src is a finding', t => {
  const src = (dir, name) => srcHash(join(dir, name), [], shims);
  const files = { 'ok.ts': 'console.log(1);\n', 'dev.ts': '// @deviation: #14 — no -0\nconsole.log(2);\n', 'nodec.ts': '// @deviation: because\nconsole.log(3);\n',
    'unmarked.ts': '// @deviation: #1 x\nconsole.log(4);\n', 'false.ts': 'console.log(5);\n', 'stale.ts': 'console.log(6);\n' };
  let cases = fixture(t, files, []);
  const dir = cases[0].file.replace(/[^/]+$/, '');
  const row = (name, extra = {}) => ({ name, src: src(dir, `${name}.ts`), exit: 0, ...extra });
  cases = fixture(t, files, [row('ok'), row('dev', { deviation: true }), row('nodec', { deviation: true }), row('unmarked'), row('false', { deviation: true }), { ...row('stale'), src: '0000000000000000' }]);
  const findings = staticFindings(cases, shims).join('\n');
  assert.doesNotMatch(findings, /^ok:|^dev:/m);
  assert.match(findings, /nodec: @deviation does not start with a number/);
  assert.match(findings, /unmarked: the file header has @deviation but the manifest row lacks/);
  assert.match(findings, /false: the manifest row has "deviation": true but the file header has no @deviation/);
  assert.match(findings, /stale: src hash 0000000000000000 ≠/);
});
test('the list of deviations matches each number and trace path both ways, including R entries', t => {
  const cases = fixture(t, {
    'a.ts': '// @deviation: #1 — x', 'a.expected': '1\n',
    'b/main.ts': '// @deviation: R1, #1 — x', 'b/main.expected': '2\n',
    'plain.ts': 'console.log(1);\n',
  }, []);
  const check = doc => deviationTableFindings(cases, doc, dirname(cases[0].file));
  const doc = '# Deviations\n### #1 One\n\nText.\n\nPrograms: `tests/trace/a.ts`, `tests/trace/b/main.ts`.\n' +
    '### R1 Node\n\nPrograms: `tests/trace/b/main.ts`.\n\n### #3 Three\n\nNo program: only the host sees it.\n';
  assert.deepEqual(check(doc), []);
  const problems = check(doc.replace('a.ts', 'gone.ts').replace('only the host sees it.', '')).join('\n');
  assert.match(problems, /#1 tests\/trace\/gone\.ts: missing the program/);
  assert.match(problems, /#1 tests\/trace\/a\.ts: not in/);
  assert.match(problems, /#3: neither a program/);
  assert.match(check(doc.replace('### R1', '### R2')).join('\n'), /R1 tests\/trace\/b\/main\.ts/);
});
test('duplicate manifest rows and orphan rows are static findings (never silently overwritten)', t => {
  const files = { 'a.ts': 'console.log(1);\n' };
  let cases = fixture(t, files, []);
  const dir = cases[0].file.replace(/[^/]+$/, '');
  const good = { name: 'a', src: srcHash(join(dir, 'a.ts'), [], shims), exit: 0 };
  cases = fixture(t, files, [{ ...good, src: '0000000000000000' }, good, { name: 'gone', src: good.src, exit: 0 }]);
  const findings = staticFindings(cases, shims).join('\n');
  assert.match(findings, /program a has several rows/);
  assert.match(findings, /program gone is in the manifest but not on disk/);
  assert.deepEqual(staticFindings(fixture(t, files, [good]), shims), []);
});
test('the real tests/trace tree has no static findings (src hashes, deviation markers, strict partition)', async () => {
  const lithNode = new URL('../../../tools/corpus/shims.mjs', import.meta.url);
  const real = await import(lithNode.href);
  assert.deepEqual(staticFindings(discoverCases(trace), real), []);
});
test('partitionFindings catches unlisted zombies, duplicate list entries and missing disk cases', () => {
  const cases = [{ name: 'own/a' }, { name: 'own/b' }, { name: 'own/zombie' }];
  const problems = partitionFindings(cases, {
    pass: new Set(['own/a', 'own/b']),
    reject: new Set(['own/b']),
    knownRed: new Set(['own/ghost']),
  }).join('\n');
  assert.match(problems, /own\/zombie: not in any corpus status list/);
  assert.match(problems, /own\/b: appears in several corpus status lists/);
  assert.match(problems, /own\/ghost: listed in known-red\.txt but missing on disk under tests\/trace/);
});
test('staticFindings rejects 0-byte .expected on passing outcome=ok cases', t => {
  const files = { 'empty.ts': 'const x = 1;\n', 'empty.expected': '' };
  let cases = fixture(t, files, []);
  const dir = cases[0].file.replace(/[^/]+$/, '');
  const row = { name: 'empty', src: srcHash(join(dir, 'empty.ts'), [], shims), exit: 0 };
  cases = fixture(t, files, [row]);
  const findings = staticFindings(cases, shims, { pass: new Set(['empty']), reject: new Set(), knownRed: new Set() }).join('\n');
  assert.match(findings, /empty: outcome=ok \(exit 0\)\s+passing corpus case has an empty \.expected/);
});
// --check --node excludes deviations. Keep the Node oracle live for pending upstream engine fixes.
test('the three regress deviations still have byte-exact Node expectations', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'lith-regex-reference-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const cases = discoverCases(trace);
  for (const name of ['own/regex-dfz-fold-word', 'own/regex-dfz-references', 'own/regex-diff-3-fold']) {
    const c = cases.find(c => c.name === name);
    assert.ok(c, name);
    const r = nodeRun(c, realShims, scratch);
    assert.equal(r.code, 0, r.skip ?? name);
    assert.deepEqual(r.unmapped, [], name);
    assert.deepEqual(r.stdout, readFileSync(join(trace, name + '.expected')), name);
  }
});
// Deviation #37 still covers unit and currency data, so --check --node skips this file.
test('localized unit and NaN rows in dev-intl-number-data match Node exactly', () => {
  const rows = readFileSync(join(trace, 'own/dev-intl-number-data.expected'), 'utf8').split('\n');
  const cases = [
    ['en', { style: 'unit', unit: 'kilogram', unitDisplay: 'long' }, 2],
    ['fr', { style: 'unit', unit: 'kilometer' }, 12],
    ['ru', {}, NaN],
    ['zh-Hant', { style: 'percent' }, NaN],
  ];
  for (const [locale, options, input] of cases) {
    const prefix = `${locale} ${JSON.stringify(options)} `;
    const value = new Intl.NumberFormat(locale, options).format(input);
    assert.deepEqual(rows.filter(row => row.startsWith(prefix)), [prefix + value]);
  }
});
test('a pass-list name that disappears needs a record line naming it', () => {
  const base = '# h\n# History:\n\nown/a\nown/b\n';
  assert.deepEqual(undocumentedRemovals(base, '# History:\n\nown/b\n'), ['own/a']);
  assert.deepEqual(undocumentedRemovals(base, '# History:\n#   2026-12-11 removed own/a: x\n\nown/b\n'), []);
  assert.deepEqual(undocumentedRemovals('own/x EC1 D5\n', ''), ['own/x']);
  assert.deepEqual(undocumentedRemovals(base, base + 'own/c\n'), []);
  // a record of a name that only begins the same names another program
  for (const other of ['own/a-2', 'own/a/b']) assert.deepEqual(undocumentedRemovals(base, `# removed ${other}: x\nown/b\n`), ['own/a'], other);
  // A pre-existing `#` comment line in baseText must not excuse a newly removed program
  const baseWithOldHistory = '# History:\n#   2025-01-01 removed own/a: old record\n\nown/a\nown/b\n';
  assert.deepEqual(undocumentedRemovals(baseWithOldHistory, '# History:\n#   2025-01-01 removed own/a: old record\n\nown/b\n'), ['own/a']);
  assert.deepEqual(undocumentedRemovals(baseWithOldHistory, '# History:\n#   2025-01-01 removed own/a: old record\n#   2026-12-28 removed own/a: new record\n\nown/b\n'), []);
});

test('evaluateCorpusLists flags not-run expect-reject/known-red entries and unlisted/pending compiler ICEs', () => {
  const expectSpec = {
    guarded: new Set(['TSS1001']),
    entries: [
      { name: 'own/rej-approved', code: 'TSS1001', ref: 'D34', pending: false },
      { name: 'own/rej-pending', code: 'TSS1001', ref: 'pending', pending: true },
    ],
  };
  const knownRed = new Set(['own/red-a']);
  const listed = new Set(['own/pass-a']);
  const regressions = evaluateCorpusLists({
    expectSpec,
    knownRed,
    listed,
    hasIntlDatagen: true,
    results: [
      { name: 'own/rej-approved', category: 'not-run', detail: 'no expected output' },
      { name: 'own/red-a', category: 'not-run', detail: 'no manifest row' },
      { name: 'own/rej-pending', category: 'ice', bucket: 'MirIce' },
      { name: 'own/unlisted-crash', category: 'backend-crash', bucket: 'SIGSEGV' },
    ],
  });
  assert.match(regressions.join('\n'), /expect-reject  own\/rej-approved: NOT RUN/);
  assert.match(regressions.join('\n'), /known-red  own\/red-a: NOT RUN/);
  assert.match(regressions.join('\n'), /own\/rej-pending: ice MirIce/);
  assert.match(regressions.join('\n'), /own\/unlisted-crash: backend-crash SIGSEGV/);
});

test('pass-list history: on the trunk the first parent is compared, and a git failure is a problem', t => {
  const root = mkdtempSync(join(tmpdir(), 'lith-reference-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: root, encoding: 'utf8' }).trim();
  mkdirSync(join(root, 'tests'), { recursive: true });
  git('init', '-q');
  const commit = list => {
    for (const name of ['pass-dev', 'expect-reject', 'known-red']) writeFileSync(join(root, `tests/${name}.txt`), name === 'pass-dev' ? list : '');
    git('add', '-A'); git('commit', '-qm', 'x', '--allow-empty');
    return git('rev-parse', 'HEAD');
  };
  const first = commit('own/a\nown/b\n');
  // a repository of one commit: the working tree is compared with it
  assert.deepEqual(passListHistory(root, first).problems, []);
  writeFileSync(join(root, 'tests/pass-dev.txt'), 'own/a\n');
  assert.match(passListHistory(root, first).problems.join(), /pass-dev\.txt: own\/b /);
  const head = commit('own/b\n');
  assert.match(passListHistory(root, head).problems.join(), /pass-dev\.txt: own\/a /);
  assert.equal(passListHistory(root, 'no-such-base').problems.length, 3);
  // a shallow clone hides the parent: not comparable is not a pass
  writeFileSync(join(root, '.git/shallow'), head + '\n');
  assert.equal(passListHistory(root, head).problems.length, 3);
});

const LIBC = process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6';
test('lith:ffi runs on Node through node:ffi: dlopen, toString, DynamicLibrary and FfiCallback', t => {
  const program = [
    'import { DynamicLibrary, FfiCallback, dlopen, toString } from "lith:ffi";',
    `const { lib, functions } = dlopen(${JSON.stringify(LIBC)}, {`,
    '  strlen: { arguments: ["string"], return: "uint64" },',
    '  strdup: { arguments: ["string"], return: "pointer" },',
    '  free: { arguments: ["pointer"], return: "void" },',
    '  qsort: { arguments: ["buffer", "uint64", "uint64", "pointer"], return: "void" },',
    '} as const);',
    'console.log(functions.strlen("héllo"), lib instanceof DynamicLibrary);',
    'const p = functions.strdup("lith"); console.log(toString(p), toString(0n)); functions.free(p);',
    'const cmp = new FfiCallback({ arguments: ["pointer", "pointer"], return: "int32" }, (a: bigint, b: bigint) => Number(toString(a)!.charCodeAt(0)) - Number(toString(b)!.charCodeAt(0)));',
    'const items = new TextEncoder().encode("c\\0b\\0a\\0");',
    'functions.qsort(items, 3n, 2n, cmp.pointer); cmp.close();',
    'console.log(new TextDecoder().decode(items).split("\\0").join(""));',
    `console.log(new DynamicLibrary(${JSON.stringify(LIBC)}).getSymbol("strlen") !== 0n);`,
    'try { console.log((functions.strlen as unknown as (x: unknown) => unknown)(5)); } catch (e) { console.log((e as Error).name); }',
    'lib.close();',
  ].join('\n');
  const cases = fixture(t, { 'ffi.ts': program + '\n' }, []);
  const scratch = mkdtempSync(join(tmpdir(), 'lith-reference-run-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const r = nodeRun(cases[0], realShims, scratch, cases[0].file.replace(/[^/]+$/, ''));
  assert.equal(r.skip, undefined);
  assert.deepEqual(r.unmapped, []);
  assert.equal(r.code, 0, r.stdout.toString());
  assert.equal(r.stdout.toString(), '6n true\nlith null\nabc\ntrue\nTypeError\n');
});
test('a lith:ffi API that node:ffi cannot express is reported loudly, even when the program catches the error', t => {
  const program = [
    'import { DynamicLibrary, dlopen, fromPointer } from "lith:ffi";',
    'try { fromPointer(1n, { arguments: [], return: "void" }); } catch { console.log("caught"); }',
    `try { dlopen(${JSON.stringify(LIBC)}, {}, { global: true }); } catch { console.log("caught"); }`,
    `try { new DynamicLibrary(${JSON.stringify(LIBC)}, { global: true }); } catch { console.log("caught"); }`,
    `dlopen(${JSON.stringify(LIBC)}, {}, { global: false }).lib.close();`,
    'console.log("done");',
  ].join('\n');
  const cases = fixture(t, { 'unmapped.ts': program + '\n' }, []);
  const scratch = mkdtempSync(join(tmpdir(), 'lith-reference-run-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const r = nodeRun(cases[0], realShims, scratch, cases[0].file.replace(/[^/]+$/, ''));
  assert.equal(r.stdout.toString(), 'caught\ncaught\ncaught\ndone\n');
  assert.deepEqual(r.unmapped.map((u) => u.split(': ')[0]), ['lith:ffi fromPointer', 'lith:ffi dlopen { global', 'lith:ffi DynamicLibrary { global']);
});

test('the report line of an uncaught error is read from what Node prints', t => {
  const cases = fixture(t, { 'e.ts': 'const e: Error & { code?: number } = new TypeError("no");\ne.code = 1;\nthrow e;\n' }, []);
  const scratch = mkdtempSync(join(tmpdir(), 'lith-reference-run-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const r = nodeRun(cases[0], realShims, scratch, cases[0].file.replace(/[^/]+$/, ''));
  assert.equal(nodeUncaught(r.stderr.toString()), 'TypeError: no');
});

// Placeholder evaluation order equals the source order: the expanded code runs on Node and side effects happen in the same order as in the same template literal without the macro.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from '../../../tools/lib/typescript.mjs';
import { readConfig } from '../compiler/config.mjs';
import { transformI18n } from '../compiler/transform.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic/', import.meta.url));
const config = { ...readConfig(join(FIXTURE, 'package.json')), missing: 'source' };
const HEAD = 'import { t, msg, plural, select, num, date } from "@typelith/i18n/macro";\n';

/** Expands body, drops the first-line imports and runs it as JS; the runtime and collection module are stubs that record arguments. Returns { log, calls, code }. */
function run(body) {
  const r = transformI18n({ file: join(FIXTURE, 'src', 'order.ts'), text: HEAD + body, collections: './c.js' }, config);
  const lines = r.code.split('\n');
  const prelude = /^(import \* as (\w+) from "[^"]+"; ){2}/.exec(lines[0]);
  const [rt, coll] = [...lines[0].matchAll(/import \* as (\w+)/g)].map((m) => m[1]);
  lines[0] = lines[0].slice(prelude[0].length);
  const js = ts.transpile(lines.join('\n'), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }).outputText;
  const log = [];
  const calls = [];
  const runtime = {
    message: (id, s, n) => { calls.push({ s, n }); return 'msg'; },
    descriptor: (id, s, n) => { calls.push({ s, n }); return 'desc'; },
    time: (d) => (typeof d === 'number' ? d : d.getTime()),
  };
  const collections = new Proxy({}, { get: () => 0 });
  new Function(rt, coll, 'log', js.replace(/export /g, ''))(runtime, collections, log);
  return { log, calls, code: r.code };
}

const SIDE = 'const s = (x: string): string => { log.push(x); return x; };\nconst n = (x: number): number => { log.push("n" + x); return x; };\n';

test('interleaved text and number placeholders are evaluated in source order', () => {
  const { log, calls, code } = run(SIDE + 'function f() { return t`${s("a")} has ${plural(n(2), { one: "# x", other: "# xs" })} and ${s("c")} at ${num(n(4))}`; }\nf();\n');
  // Order of the same template literal on Node
  const plain = [];
  const S = (x) => { plain.push(x); return x; }, N = (x) => { plain.push('n' + x); return x; };
  void `${S('a')} has ${N(2)} and ${S('c')} at ${N(4)}`;
  assert.deepEqual(log, plain);
  assert.deepEqual(log, ['a', 'n2', 'c', 'n4']);
  assert.deepEqual(calls, [{ s: ['a', 'c'], n: [2, 4] }]);
  assert.match(code, /\(\(__v\d+: string, __v\d+: number, __v\d+: string, __v\d+: number\) => /);
});

test('descriptor values follow the order of the values object; msg keeps its slot names', () => {
  const { log, calls } = run(SIDE + 'function f() { return [t({ message: "{a} {k, plural, one {#} other {#}} {b}", values: { b: s("b"), k: n(1), a: s("a") } }), msg`${s("x")} ${num(n(5))} ${s("y")}`]; }\nf();\n');
  assert.deepEqual(log, ['b', 'n1', 'a', 'x', 'n5', 'y']);
  assert.deepEqual(calls, [{ s: ['a', 'b'], n: [1] }, { s: ['x', 'y'], n: [5] }]);
});

test('no wrapper when the groups are already in source order; the line count is kept', () => {
  const r = run(SIDE + 'function f() { return t`${s("a")} ${s("b")} ${plural(n(1), { one: "#", other: "#" })}`; }\nf();\n');
  assert.deepEqual(r.log, ['a', 'b', 'n1']);
  assert.doesNotMatch(r.code, /__v\d+/);
  const body = SIDE + 'function f() { return t`${n(1) > 0 ? "p" : "q"}\n${plural(n(2), { one: "#", other: "#" })}\n${s("z")}`; }\nf();\n';
  const multi = run(body);
  assert.deepEqual(multi.log, ['n1', 'n2', 'z']);
  assert.match(multi.code, /__v\d+/);
  assert.equal(multi.code.split('\n').length, (HEAD + body).split('\n').length);
});

test('a bare identifier is read in source order when another placeholder may write it', () => {
  const { calls } = run(SIDE + 'let k = 1;\nfunction f() { return t`${plural(k, { one: "# x", other: "# xs" })} then ${s(String(++k))}`; }\nf();\n');
  let k = 1;
  const plain = [k, String(++k)];
  assert.deepEqual(calls, [{ s: [plain[1]], n: [plain[0]] }]);
  // Pure reads are not wrapped
  const reads = run(SIDE + 'const k = 2, g = "g";\nfunction f() { return t`${plural(k, { one: "# x", other: "# xs" })} ${g}`; }\nf();\n');
  assert.doesNotMatch(reads.code, /__v\d+/);
});

test('a value that is both text and a number or date is evaluated once', () => {
  const { log, calls } = run(SIDE + 'let i = 0;\nfunction f() { return [t({ message: "{x} / {x, number}", values: { x: ++i } }), t({ message: "{a} {d, date} {d} {b, number} {b}", values: { b: n(1), d: n(5), a: s("a") } })]; }\nf();\n');
  assert.deepEqual(log, ['n1', 'n5', 'a']);
  assert.deepEqual(calls, [{ s: ['1'], n: [1] }, { s: ['a', '5', '1'], n: [5, 1] }]);
});

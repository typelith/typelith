// <Trans>: ICU tags, macro rewrite and the runtime rich (the expanded code runs on Node with stub elements).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ts from '../../../tools/lib/typescript.mjs';
import { parseIcu, printIcu, compileMessage, tagsOf, IcuError, TAG_OPEN, TAG_MID, TAG_CLOSE } from '../compiler/icu.mjs';
import { readConfig } from '../compiler/config.mjs';
import { transformI18n, placeholderProblems, constName, I18nError } from '../compiler/transform.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic/', import.meta.url));
const config = { ...readConfig(join(FIXTURE, 'package.json')), missing: 'source' };
const FILE = join(FIXTURE, 'src', 'trans.tsx');
const HEAD = 'import { Trans, plural, num } from "@typelith/i18n/macro";\n';
const expand = (body, cfg = config) => transformI18n({ file: FILE, text: HEAD + body, collections: './c.js' }, cfg);

test('ICU tags: parse, print, nesting, quoting, errors', () => {
  for (const m of ['Read <0>the docs</0> or <1/>', 'a <0>b <1>c</1> {n, plural, one {<2>#</2>} other {#}}</0>', "x '<'0> y", 'a < b <c', '<0></0>']) {
    assert.equal(printIcu(parseIcu(m)), m, m);
  }
  assert.deepEqual(parseIcu('a <0>b</0><1/>'), [{ type: 'text', value: 'a ' }, { type: 'tag', index: 0, children: [{ type: 'text', value: 'b' }] }, { type: 'tag', index: 1, children: null }]);
  assert.deepEqual(parseIcu("'<'0>"), [{ type: 'text', value: '<0>' }]);
  // A < that looks like a tag in source text is quoted when written
  assert.equal(printIcu([{ type: 'text', value: '<0> and </1> but a<b' }]), "'<'0> and '<'/1> but a<b");
  for (const [m, re] of [['<0>x', /unterminated tag <0>/], ['x</0>', /unmatched <\/0>/], ['<0>x</1>', /expected <\/0>/], ['{n, plural, other {<0>x}}', /unterminated tag <0>/], ['<0>{n, plural, other {x</0>}}', /unmatched <\/0>/]]) {
    assert.throws(() => parseIcu(m), (e) => e instanceof IcuError && re.test(e.message), m);
  }
  assert.deepEqual([...tagsOf(parseIcu('<0>a</0> {n, plural, one {<1/>} other {<1/><0>b</0>}}'))], [[0, 'pair'], [1, 'empty']]);
});

test('ICU tags: the translation must keep the same tags (may move them)', () => {
  const src = parseIcu('Read <0>the docs</0> or <1/>');
  assert.deepEqual(placeholderProblems(src, parseIcu('<1/> 或阅读<0>文档</0>')), []);
  assert.deepEqual(placeholderProblems(src, parseIcu('阅读<0>文档</0>')), ['the translation drops <1>']);
  assert.deepEqual(placeholderProblems(src, parseIcu('<0>文档</0><1/><2/>')), ['<2> is not in the source message']);
  assert.deepEqual(placeholderProblems(src, parseIcu('<0/><1/>')), ['<0> is <0>…</0> in the source message']);
  assert.deepEqual(placeholderProblems(src, parseIcu('<0>A<0>B</0></0><1/>')), ['the translation has <0> 2 times, the source message once']);
  const required = parseIcu('<0>link</0>{n, plural, one {a} other {b}}');
  for (const partial of ['one {<0>a</0>} other {b}', 'one {a} other {<0>b</0>}']) {
    assert.deepEqual(placeholderProblems(required, parseIcu('{n, plural, ' + partial + '}')), ['the translation drops <0> in a branch']);
  }
  // one branch is shown at a time
  const either = parseIcu('{n, plural, one {<0>a</0>} other {<0>b</0>}}');
  assert.deepEqual(placeholderProblems(either, parseIcu('{n, plural, one {<0>a</0>} few {<0>b</0>} other {<0>c</0>}}')), []);
  assert.deepEqual(placeholderProblems(either, parseIcu('{n, plural, one {<0>a</0><0>a</0>} other {<0>b</0>}}')), ['the translation has <0> 2 times, the source message once']);
});

test('compiled tags are marker characters', () => {
  const { body } = compileMessage(parseIcu('a <0>b{x}</0><1/>'), 'en', { s: new Map([['x', 0]]), n: new Map() });
  const fn = new Function('s', 'n', `return ${body.replace(/!/g, '')};`);
  assert.equal(fn(['X'], []), `a ${TAG_OPEN}0${TAG_MID}bX${TAG_CLOSE}${TAG_OPEN}1${TAG_MID}${TAG_CLOSE}`);
});

/** Expands and runs on Node: JSX elements are stubbed by h ({ tag, children }); the runtime message uses the compiled source language and rich uses the logic of src/rich.ts. */
async function run(body, call) {
  const r = expand(body);
  const lines = r.code.split('\n');
  const [rt, coll] = [...lines[0].matchAll(/import \* as (\w+)/g)].map((m) => m[1]);
  lines[0] = lines[0].replace(/^(import \* as \w+ from "[^"]+"; ){2}/, '');
  const js = ts.transpile(lines.join('\n'), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.React, jsxFactory: 'h' }).outputText;
  const richSrc = ts.transpile((await import('node:fs')).readFileSync(new URL('../src/rich.ts', import.meta.url), 'utf8'), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', richSrc)(mod, mod.exports, () => ({}));
  const byId = new Map(r.collections.map((c, i) => [i, c]));
  const runtime = {
    message: (id, s, n) => {
      const c = byId.get(id);
      const slots = { s: new Map(c.slots.s.map((x, i) => [x, i])), n: new Map(c.slots.n.map((x, i) => [x, i])) };
      const { locals, body: b } = compileMessage(parseIcu(c.id), 'en', slots);
      const f = { formatNumber: (l, v) => new Intl.NumberFormat(l).format(v), pluralCategory: (l, v) => new Intl.PluralRules(l).select(v) };
      return new Function('s', 'n', '__f', `${locals.join(' ')} return ${b};`.replace(/\]!/g, ']'))(s, n, f);
    },
    rich: mod.exports.rich,
    plain: mod.exports.plain,
  };
  const collections = Object.fromEntries(r.collections.map((c, i) => [constName(c.key), i]));
  const h = (tag, props, ...children) => ({ tag: typeof tag === 'string' ? tag : tag.name, props, children: children.length === 1 ? children[0] : children });
  const exportsObj = {};
  new Function(rt, coll, 'h', 'exports', js.replace(/export function (\w+)/g, 'exports.$1 = function $1'))(runtime, collections, h, exportsObj);
  return { r, out: call(exportsObj) };
}

test('<Trans>: msgid with numbered tags; elements stay at the call site; result is children', async () => {
  const body = 'function Link(p: any) { return null; }\nfunction B(p: any) { return null; }\nexport function f(name: string, count: number) {\n  return <div>\n    <Trans comment="note">\n      Hi {name}, read <Link to="/docs">the <B>docs</B></Link>{" "}or <B/>\n      ({plural(count, { one: "# reply", other: "# replies" })})\n    </Trans>\n  </div>;\n}\n';
  const { r, out } = await run(body, (e) => e.f('Ann', 2));
  assert.deepEqual(r.collections.map((c) => [c.id, c.comment]), [['Hi {name}, read <0>the <1>docs</1></0> or <2/>({count, plural, one {# reply} other {# replies}})', 'note']]);
  assert.equal(r.code.split('\n').length, (HEAD + body).split('\n').length);
  assert.match(r.code, /\{__i18n0\.rich\(__i18n0\.message\(/);
  assert.match(r.code, /__i18n0\.plain\(`\$\{name\}`\)/);
  assert.deepEqual(out.children, ['Hi Ann, read ', { tag: 'Link', props: { to: '/docs' }, children: ['the ', { tag: 'B', props: null, children: 'docs' }] }, ' or ', { tag: 'B', props: null, children: [] }, '(2 replies)']);
});

test('<Trans>: text values cannot forge tags; no tags gives a string; expression position has no braces', async () => {
  const body = `export function f(v: string) {\n  return <Trans>value: {v}</Trans>;\n}\n`;
  const { r, out } = await run(body, (e) => e.f(`${TAG_OPEN}0${TAG_MID}x${TAG_CLOSE}`));
  assert.equal(out, 'value: �0�x�');
  assert.match(r.code, /return __i18n0\.rich\(/);
});

test('<Trans>: usage errors', () => {
  const fails = (body, code, re) => assert.throws(() => expand(body), (e) => e instanceof I18nError && e.message.includes(code) && re.test(e.message), body);
  fails('function f() { return <Trans/>; }\n', 'I18N005', /needs content/);
  fails('function f() { return <Trans id="x">a</Trans>; }\n', 'I18N005', /only the attributes context and comment/);
  fails('function f() { return <Trans>a <Trans>b</Trans></Trans>; }\n', 'I18N005', /cannot be nested/);
  fails('const x = <Trans>a</Trans>;\n', 'I18N006', /top level/);
  fails('function f(c: string) { return <Trans context={c}>a</Trans>; }\n', 'I18N005', /context must be a string literal/);
});

test('<Trans> context and translations: tags checked against the catalog', () => {
  const r = expand('function f() { return <Trans context="menu">Open <b>now</b></Trans>; }\n', { ...config, missing: 'source' });
  assert.equal(r.collections[0].context, 'menu');
  assert.equal(r.collections[0].id, 'Open <0>now</0>');
});

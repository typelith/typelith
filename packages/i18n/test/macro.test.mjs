// Syntax macro of @typelith/i18n (compiler/transform.mjs), collection module (catalogModule in compiler/index.mjs) and configuration (compiler/config.mjs).
// Macro input is given as text (the file need not exist); catalogs come from fixtures/basic (lith.locales = en, zh-Hans, ru; catalogs = src/{dir}/locales/{locale}.po).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, catalogOf, ConfigError } from '../compiler/config.mjs';
import { transformI18n, constName, I18nError } from '../compiler/transform.mjs';
import { syntaxMacro, catalogModule } from '../compiler/index.mjs';

const FIXTURE = fileURLToPath(new URL('./fixtures/basic/', import.meta.url));
const PKG = join(FIXTURE, 'package.json');
const base = readConfig(PKG);
const FILE = join(FIXTURE, 'src', 'app.ts');
const HEAD = 'import { t, msg, plural, select, selectOrdinal, num, date } from "@typelith/i18n/macro";\n';

function expand(body, { missing = 'source', file = FILE, head = HEAD } = {}) {
  return transformI18n({ file, text: head + body, collections: './__lith_macro_i18n.js' }, { ...base, missing });
}
function fails(body, code, re, options) {
  assert.throws(() => expand(body, options), (e) => {
    assert.ok(e instanceof I18nError, String(e));
    assert.match(e.message, new RegExp(`^${(options?.file ?? FILE).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\d+:\\d+: ${code}: `), e.message);
    if (re) assert.match(e.message, re);
    return true;
  });
}
const ids = (r) => r.collections.map((c) => c.id);

test('t`…`: rewritten to a dense-id lookup; macro import removed; prelude on line 1; lines kept', () => {
  const r = expand('function f(name: string): string {\n  return t`Hello ${name}` + t`Bye\n${name}`;\n}\n');
  const lines = r.code.split('\n');
  assert.equal(lines.length, 6); // 5 input lines + final newline
  assert.equal(lines[0], 'import * as __i18n0 from "@typelith/i18n/internal"; import * as __i18nc1 from "./__lith_macro_i18n.js"; ');
  const hello = constName('src/locales/{locale}.po\u0004\u0004Hello {name}');
  assert.equal(lines[2], `  return __i18n0.message(__i18nc1.${hello}, [\`\${name}\`], []) + __i18n0.message(__i18nc1.${constName('src/locales/{locale}.po\u0004\u0004Bye\n{name}')}, [\`\${name}\`], []`);
  assert.equal(lines[3], ');');
  assert.deepEqual(ids(r), ['Hello {name}', 'Bye\n{name}']);
  assert.deepEqual(r.collections[0].slots, { s: ['name'], n: [] });
  assert.equal(r.collections[0].translations['zh-Hans'], '你好，{name}');
  assert.equal(r.collections[0].translations.ru, 'Привет, {name}');
  // Dependencies: the file and its catalog per locale (none read for the source locale)
  assert.deepEqual(r.deps.sort(), [FILE, join(FIXTURE, 'src/locales/ru.po'), join(FIXTURE, 'src/locales/zh-Hans.po')].sort());
  // Source map: the unchanged `function` is on source line 2
  assert.equal(r.map.version, 3);
});

test('placeholder names: identifiers and members by name, the rest by position; the same text is the same value', () => {
  const r = expand('function f(a: { name: string }, b: { name: string }, n: number) {\n  return t`${a.name} ${b.name} ${a.name} ${n + 1} ${n} ${"x"}`;\n}\n');
  assert.deepEqual(ids(r), ['{name} {0} {name} {1} {n} {2}']);
  assert.match(r.code, /\[`\$\{a\.name\}`, `\$\{b\.name\}`, `\$\{n \+ 1\}`, `\$\{n\}`, `\$\{"x"\}`\], \[\]/);
});

test('a value behind a call is its own placeholder; <Trans> takes no element or boolean value', () => {
  const r = expand('function f(it: any) { return t`${it.next().value} ${it.next().value}`; }\n');
  assert.deepEqual(ids(r), ['{value} {0}']);
  for (const value of ['show && <b/>', 'n > 1', 'show ? <b/> : "x"']) {
    fails(`function f(show: boolean, n: number) { return <Trans>a {${value}}</Trans>; }\n`, 'I18N005', /element|boolean/, { head: 'import { Trans } from "@typelith/i18n/macro";\n', file: join(FIXTURE, 'src', 'app.tsx') });
  }
});

test('plural / select / selectOrdinal / num / date inside t, and on their own', () => {
  const r = expand([
    'function f(count: number, g: string, p: number, d: Date) {',
    '  return [',
    '    t`You have ${plural(count, { 0: "none", one: "# message", other: `# messages from ${g}` })}`,',
    '    select(g, { female: "her", other: "their" }),',
    '    t`${selectOrdinal(p, { one: "#st", two: "#nd", few: "#rd", other: "#th" })} at ${num(0.5, "percent")} on ${date(d, "short")}`,',
    '  ];',
    '}',
    '',
  ].join('\n'));
  assert.deepEqual(ids(r), [
    'You have {count, plural, =0 {none} one {# message} other {# messages from {g}}}',
    '{g, select, female {her} other {their}}',
    '{p, selectordinal, one {#st} two {#nd} few {#rd} other {#th}} at {0, number, percent} on {d, date, short}',
  ]);
  assert.deepEqual(r.collections.map((c) => c.slots), [{ s: ['g'], n: ['count'] }, { s: ['g'], n: [] }, { s: [], n: ['p', '0', 'd'] }]);
  assert.match(r.code, /\[`\$\{g\}`\], \[count\]\)/);
  assert.match(r.code, /\[\], \[p, 0\.5, __i18n0\.time\(d\)\]\)/);
});

test('descriptors: context and comment, ICU strings with values, msg with deferred values, t(value) → translate', () => {
  const r = expand([
    'const A = msg({ message: "Open", context: "menu" });',
    'const B = msg({ message: "Hi {name}, {n, plural, one {# new} other {# new}}" });',
    'const C = msg`Saved ${3} items`;',
    'function f(user: string, k: number) {',
    '  return [t({ message: "Open", context: "verb", comment: "a button" }), t({ message: "Hi {name}, {n, plural, one {# new} other {# new}}", values: { name: user, n: k } }), t(A)];',
    '}',
    '',
  ].join('\n'));
  assert.deepEqual(r.collections.map((c) => [c.context, c.comment, c.id]), [
    ['menu', undefined, 'Open'],
    [undefined, undefined, 'Hi {name}, {n, plural, one {# new} other {# new}}'],
    [undefined, undefined, 'Saved {0} items'],
    ['verb', 'a button', 'Open'],
    [undefined, undefined, 'Hi {name}, {n, plural, one {# new} other {# new}}'],
  ]);
  assert.notEqual(r.collections[0].key, r.collections[3].key);
  assert.equal(r.collections[1].key, r.collections[4].key);
  const lines = r.code.split('\n');
  assert.match(lines[2], /__i18n0\.descriptor\(__i18nc1\.M_\w+, \["\{name\}"\], \[NaN\], \["name"\], \["n"\]\)/);
  assert.match(lines[3], /__i18n0\.descriptor\(__i18nc1\.M_\w+, \[`\$\{3\}`\], \[\], \["0"\], \[\]\)/);
  assert.match(lines[5], /\[`\$\{user\}`\], \[k\]\)/);
  assert.match(lines[5], /__i18n0\.translate\(A\)\]/);
});

test('nested t, shadowed names and type-only imports are left alone', () => {
  const r = expand([
    'import type { PluralForms } from "@typelith/i18n/macro";',
    'function f(x: string) {',
    '  const g = (t: (s: TemplateStringsArray) => string) => t`not ours`;',
    '  return t`Outer ${t`inner ${x}`} end`;',
    '}',
    '',
  ].join('\n'));
  assert.deepEqual(ids(r), ['inner {x}', 'Outer {0} end']);
  assert.match(r.code, /import type \{ PluralForms \} from "@typelith\/i18n\/macro";/);
  assert.match(r.code, /=> t`not ours`;/);
  assert.match(r.code, /__i18n0\.message\(__i18nc1\.M_\w+, \[`\$\{__i18n0\.message\(__i18nc1\.M_\w+, \[`\$\{x\}`\], \[\]\)\}`\], \[\]\)/);
});

test('a file that does not import the macros is not touched', () => {
  assert.equal(expand('export const x = 1;\n', { head: 'import { i18n } from "@typelith/i18n";\n' }), undefined);
});

test('{dir} catalogs: a file under src/sub uses src/sub/locales', () => {
  const r = expand('function f(name: string) { return t`Hello ${name}`; }\n', { file: join(FIXTURE, 'src', 'sub', 'page.ts') });
  assert.equal(r.collections[0].catalog, 'src/sub/locales/{locale}.po');
  assert.equal(r.collections[0].translations['zh-Hans'], '子目录：你好，{name}');
  assert.equal(catalogOf(base, join(FIXTURE, 'main.ts')), undefined);
  fails('function f() { return t`x`; }\n', 'I18N005', /outside the catalogs/, { file: join(FIXTURE, 'main.ts') });
});

test('I18N001: ICU syntax errors in a descriptor string and in a translation', () => {
  fails('function f() { return t({ message: "Hello {name" }); }\n', 'I18N001', /not a valid ICU message/);
  fails('function f() { return t`Broken`; }\n', 'I18N001', /src\/locales\/ru\.po:\d+: the ru translation is not a valid ICU message/);
});

test('I18N002: missing translations follow lith.i18n.missing', () => {
  const body = 'function f() { return t`Nobody translated this`; }\n';
  fails(body, 'I18N002', /no zh-Hans translation of "Nobody translated this" in src\/locales\/zh-Hans\.po/, { missing: 'error' });
  const warned = expand(body, { missing: 'warn' });
  assert.deepEqual(warned.warnings.map((w) => [w.code, w.line, w.column, w.message]), [
    ['I18N002', 2, 23, 'no zh-Hans translation of "Nobody translated this" in src/locales/zh-Hans.po'],
    ['I18N002', 2, 23, 'no ru translation of "Nobody translated this" in src/locales/ru.po'],
  ]);
  assert.deepEqual(expand(body, { missing: 'source' }).warnings, []);
  // A fuzzy entry counts as untranslated
  fails('function f() { return t`Good morning`; }\n', 'I18N002', /zh-Hans .*\(the entry is fuzzy\)/, { missing: 'error' });
});

test('I18N003: translation placeholders must match the source', () => {
  fails('function f(name: string) { return t`Bye ${name}`; }\n', 'I18N003', /\{user\} is not in the source message; the translation drops \{name\}/);
  fails('function f(label: string) { return t`Item ${label}`; }\n', 'I18N003', /\{label\} is a number in the translation but text in the source/);
  fails('function f(name: string) { return t`Dropped ${name}`; }\n', 'I18N003', /the translation drops \{name\}/);
});

test('I18N004: plural categories of the locale', () => {
  // ru needs one / few / many / other
  fails('function f(n: number) { return t`${plural(n, { one: "# file", other: "# files" })}`; }\n', 'I18N004', /ru translation lacks the categories few, many/);
  // The source message lacks one of the source locale (en)
  fails('function f(n: number) { return plural(n, { other: "# files" }); }\n', 'I18N004', /en categories one/);
});

test('I18N005: macros used other than as macros, bad forms and styles', () => {
  fails('const f = t;\n', 'I18N005', /is a macro/);
  fails('function f(n: number, forms: { other: string }) { return plural(n, forms); }\n', 'I18N005', /object literal of forms/);
  fails('function f(n: number) { return plural(n, { single: "x", other: "y" }); }\n', 'I18N005', /not a plural category/);
  fails('function f(g: string) { return select(g, { female: "her" }); }\n', 'I18N005', /needs an 'other' form/);
  fails('function f(n: number) { return num(n, "money"); }\n', 'I18N005', /num style must be one of/);
  fails('function f(m: string) { return t({ message: m }); }\n', 'I18N005', /expected a string or template literal/);
  fails('function f() { return t({ message: "Hi {name}" }); }\n', 'I18N005', /no value for \{name\}/);
  fails('function f(x: string) { return t({ message: "Hi", values: { x } }); }\n', 'I18N005', /\{x\} is not in the message/);
  fails('function f() { return 1; }\n', 'I18N005', /has no macro 'tt'/, { head: 'import { tt } from "@typelith/i18n/macro";\n' });
});

test('I18N006: t at the top level of a module (use msg)', () => {
  fails('export const title = t`Hello`;\n', 'I18N006', /use msg`…` here/);
  fails('export const n = plural(2, { one: "# x", other: "# xs" });\n', 'I18N006');
  fails('class A { static label = t`Hello`; }\n', 'I18N006');
  // Allowed in functions, arrow functions, methods and instance fields
  const r = expand('const f = () => t`A`;\nclass B { label = t`B`; m() { return t`C`; } get g() { return t`D`; } }\nexport const later = msg`E`;\n');
  assert.deepEqual(ids(r), ['A', 'B', 'C', 'D', 'E']);
});

test('collections module: dense ids in file order, one id per key, source fallback, per-locale tables', () => {
  const a = expand('function f(name: string) { return t`Hello ${name}` + t`Only here`; }\n', { file: join(FIXTURE, 'src', 'a.ts') });
  const b = expand('function g(name: string) { return t`Hello ${name}` + t({ message: "Open", context: "x" }); }\n', { file: join(FIXTURE, 'src', 'b.ts') });
  const text = catalogModule([{ file: 'a', collections: a.collections }, { file: 'b', collections: b.collections }], base);
  const consts = [...text.matchAll(/^export const (M_\w+) = (\d+);$/gm)].map((m) => [m[1], Number(m[2])]);
  assert.deepEqual(consts.map(([, id]) => id), [0, 1, 2]);
  assert.equal(consts[0][0], a.collections[0].key && constName(a.collections[0].key));
  assert.match(text, /^\/\/ zh-Hans\nfunction c1\(\): __f\.Catalog \{\n  return \[\n    \(s: readonly string\[\], n: readonly number\[\]\): string => "你好，" \+ s\[0\]!,\n    \(s: readonly string\[\], n: readonly number\[\]\): string => "Only here",/m);
  assert.match(text, /__f\.register\(\["en","zh-Hans","ru"\], 0, \[c0, c1, c2\]\);\n$/);
  // With no files: an empty catalog, still registered
  assert.match(catalogModule([], base), /__f\.register\(\["en","zh-Hans","ru"\], 0, \[c0, c1, c2\]\);/);
});

test('syntaxMacro: lith.locales / sourceLocale / i18n config errors', () => {
  const dir = fileURLToPath(new URL('../../../out/test-lith-i18n/config/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const write = (lith) => { const f = join(dir, 'package.json'); writeFileSync(f, JSON.stringify({ name: 'x', lith })); return f; };
  assert.throws(() => syntaxMacro({ configFile: write({}) }), (e) => e instanceof ConfigError && /locales must be a non-empty array/.test(e.message));
  assert.throws(() => syntaxMacro({ configFile: write({ locales: ['en', 'EN'] }) }), /twice/);
  assert.throws(() => syntaxMacro({ configFile: write({ locales: ['en'], sourceLocale: 'de' }) }), /sourceLocale \('de'\) must be one of/);
  assert.throws(() => syntaxMacro({ configFile: write({ locales: ['en'], i18n: { catalogs: 'x.po' } }) }), /containing \{locale\}/);
  assert.throws(() => syntaxMacro({ configFile: write({ locales: ['en'], i18n: { missing: 'ignore' } }) }), /missing must be one of/);
  const m = syntaxMacro({ configFile: write({ locales: ['zh-Hans', 'en'] }) });
  assert.equal(m.name, 'i18n');
  assert.equal(m.applies('a.ts', 'import { t } from "@typelith/i18n/macro"'), true);
  assert.equal(m.applies('a.ts', 'export {}'), false);
  assert.match(m.collectionsModule([]), /register\(\["zh-Hans","en"\], 0,/);
});

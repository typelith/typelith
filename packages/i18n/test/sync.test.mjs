// Sync and check of .po (compiler/sync.mjs, compiler/cli.mjs). Each test builds a small package under out/test-lith-i18n/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../compiler/cli.mjs';
import { parsePo, writePo } from '../src/po.ts';

const OUT = fileURLToPath(new URL('../../../out/test-lith-i18n/', import.meta.url));

function pkg(name, files, lith = {}) {
  const dir = join(OUT, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, type: 'module', lith: { locales: ['en', 'zh-Hans', 'ru'], sourceLocale: 'en', i18n: { catalogs: 'src/{dir}/locales/{locale}.po', missing: 'warn' }, ...lith } }, null, 2));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  return {
    dir,
    cli: (...args) => run(args, { cwd: dir }),
    read: (f) => readFileSync(join(dir, f), 'utf8'),
    write: (f, text) => writeFileSync(join(dir, f), text),
    exists: (f) => existsSync(join(dir, f)),
  };
}
const HEAD = 'import { t, msg, plural } from "@typelith/i18n/macro";\n';

test('--sync creates the catalogs: program order, references, comments, empty translations', () => {
  const p = pkg('create', {
    'src/main.ts': HEAD + 'import { page } from "./inbox/page.js";\nexport function main(n: number) { return t`Hello` + page(n); }\n',
    'src/inbox/page.ts': HEAD + 'export function page(n: number) { return t({ message: "Open", context: "verb", comment: "a button" }) + t`${plural(n, { one: "# file", other: "# files" })}`; }\n',
  });
  const r = p.cli('src/main.ts', '--sync');
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.deepEqual(r.lines.filter((l) => l.startsWith('info src')), [
    'info src/inbox/locales/zh-Hans.po: created (2 new, 0 obsolete)',
    'info src/inbox/locales/ru.po: created (2 new, 0 obsolete)',
    'info src/locales/zh-Hans.po: created (1 new, 0 obsolete)',
    'info src/locales/ru.po: created (1 new, 0 obsolete)',
  ]);
  assert.equal(p.read('src/inbox/locales/zh-Hans.po'), [
    'msgid ""',
    'msgstr ""',
    '"Language: zh-Hans\\n"',
    '"MIME-Version: 1.0\\n"',
    '"Content-Type: text/plain; charset=UTF-8\\n"',
    '"Content-Transfer-Encoding: 8bit\\n"',
    '"X-Generator: @typelith/i18n\\n"',
    '',
    '#. a button',
    '#: src/inbox/page.ts',
    'msgctxt "verb"',
    'msgid "Open"',
    'msgstr ""',
    '',
    '#: src/inbox/page.ts',
    'msgid "{n, plural, one {# file} other {# files}}"',
    'msgstr ""',
    '',
  ].join('\n'));
  assert.equal(p.exists('src/locales/en.po'), false, 'no catalog for the source locale');
  // An empty translation counts as missing (missing: warn → warning, not a failure)
  assert.equal(r.lines.filter((l) => l.startsWith('warning I18N002')).length, 6);
  // Sync again: no change; the check passes (warnings only)
  assert.deepEqual(p.cli('src/main.ts', '--sync').lines.filter((l) => l.includes('updated') || l.includes('created')), []);
  assert.equal(p.cli('src/main.ts', '--i18n-check').code, 0);
});

test('--sync keeps translations, translator comments and flags; removed messages become #~ and come back', () => {
  const p = pkg('merge', {
    'src/main.ts': HEAD + 'export function main() { return t`Keep` + t`Drop`; }\n',
  });
  p.cli('src/main.ts', '--sync');
  const zh = parsePo(p.read('src/locales/zh-Hans.po'));
  zh.entries[0].str = '保留';
  zh.entries[0].comments = ['translator note'];
  zh.entries[1].str = '丢弃';
  zh.entries[1].flags = ['fuzzy'];
  p.write('src/locales/zh-Hans.po', writePo(zh));
  p.write('src/main.ts', HEAD + 'export function main() { return t`New` + t`Keep`; }\n');
  const r = p.cli('src/main.ts', '--sync');
  assert.ok(r.lines.includes('info src/locales/zh-Hans.po: updated (1 new, 1 obsolete)'), r.lines.join('\n'));
  assert.equal(p.read('src/locales/zh-Hans.po').split('\n\n').slice(1).join('\n\n'), [
    '#: src/main.ts\nmsgid "New"\nmsgstr ""',
    '# translator note\n#: src/main.ts\nmsgid "Keep"\nmsgstr "保留"',
    '#, fuzzy\n#~ msgid "Drop"\n#~ msgstr "丢弃"\n',
  ].join('\n\n'));
  // The message returns: translation and flags revive
  p.write('src/main.ts', HEAD + 'export function main() { return t`Drop`; }\n');
  p.cli('src/main.ts', '--sync');
  const back = parsePo(p.read('src/locales/zh-Hans.po'));
  assert.deepEqual(back.entries.map((e) => [e.id, e.str, e.fuzzy]), [['Drop', '丢弃', true]]);
  assert.deepEqual(back.obsolete.map((e) => e.id), ['New', 'Keep']);
  // --clean deletes obsolete entries
  p.cli('src/main.ts', '--sync', '--clean');
  assert.deepEqual(parsePo(p.read('src/locales/zh-Hans.po')).obsolete, []);
});

test('--i18n-check: out-of-date catalogs (I18N007) and every catalog problem at once; nothing is written', () => {
  const p = pkg('check', {
    'src/main.ts': HEAD + 'export function main(name: string, n: number) { return t`Hello ${name}` + t`${plural(n, { one: "# file", other: "# files" })}` + t`Bye`; }\n',
  }, { i18n: { catalogs: 'src/{dir}/locales/{locale}.po', missing: 'error' } });
  const missing = p.cli('src/main.ts', '--i18n-check');
  assert.equal(missing.code, 1);
  assert.deepEqual(missing.lines.filter((l) => l.startsWith('error I18N007')), [
    'error I18N007: src/locales/zh-Hans.po does not exist: run lith-i18n --sync',
    'error I18N007: src/locales/ru.po does not exist: run lith-i18n --sync',
  ]);
  assert.equal(p.exists('src/locales/zh-Hans.po'), false);
  p.cli('src/main.ts', '--sync');
  const write = (f, pairs) => {
    const po = parsePo(p.read(f));
    for (const e of po.entries) if (pairs[e.id] !== undefined) e.str = pairs[e.id];
    p.write(f, writePo(po));
  };
  write('src/locales/zh-Hans.po', { 'Hello {name}': '你好，{user}', '{n, plural, one {# file} other {# files}}': '{n, plural, other {# 个文件}}', Bye: '再见' });
  write('src/locales/ru.po', { 'Hello {name}': 'Привет, {name', '{n, plural, one {# file} other {# files}}': '{n, plural, one {# файл} other {# файла}}' });
  const r = p.cli('src/main.ts', '--i18n-check');
  assert.equal(r.code, 1);
  const codes = r.lines.filter((l) => l.startsWith('error') || l.startsWith('warning')).map((l) => l.split(':')[0] + ' ' + l.match(/(zh-Hans|ru)\.po/)?.[1]);
  assert.deepEqual(codes, ['error I18N003 zh-Hans', 'error I18N001 ru', 'error I18N004 ru', 'error I18N002 ru']);
  assert.match(r.lines.find((l) => l.startsWith('error I18N003')), /^error I18N003: src\/main\.ts:2:56: src\/locales\/zh-Hans\.po:\d+: the zh-Hans translation does not match the placeholders/);
  // Source changed without a catalog sync: stale
  p.write('src/main.ts', HEAD + 'export function main() { return t`Bye` + t`Added`; }\n');
  const stale = p.cli('src/main.ts', '--i18n-check');
  assert.ok(stale.lines.includes('error I18N007: src/locales/zh-Hans.po is out of date (1 new, 2 obsolete): run lith-i18n --sync'), stale.lines.join('\n'));
});

test('source errors stop before the catalogs; usage errors', () => {
  const p = pkg('errors', { 'src/main.ts': HEAD + 'export const x = t`Top level`;\n' });
  const r = p.cli('src/main.ts', '--sync');
  assert.equal(r.code, 1);
  assert.match(r.lines[0], /^error I18N006: src\/main\.ts:2:18: /);
  assert.equal(p.exists('src/locales/zh-Hans.po'), false);
  assert.equal(p.cli('src/main.ts').code, 2);
  assert.equal(p.cli('src/main.ts', '--sync', '--i18n-check').code, 2);
  assert.equal(p.cli('src/main.ts', '--i18n-check', '--clean').code, 2);
});

test('the lapis-trace-i18n suite keeps its catalogs in sync', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const r = run(['tests/lapis/traces/i18n/forms.tsx', 'tests/lapis/traces/i18n/switch.tsx', 'tests/lapis/traces/i18n/order.tsx', 'tests/lapis/traces/i18n/trans.tsx', 'tests/lapis/traces/i18n/plural-pound.tsx', '--i18n-check'], { cwd: root });
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.equal(r.lines.at(-1), 'info 26 message(s), 2 catalog file(s), 0 error(s), 0 warning(s)');
});

for (const [kind, body, directive] of [
  ['active', 'msgid "File"\nmsgid_plural "Files"\nmsgstr[0] "Файл"\nmsgstr[1] "Файлы"', 'msgid_plural'],
  ['indexed', 'msgid "File"\nmsgstr[0] "Файл"', 'msgstr[0]'],
  ['obsolete', '#~ msgid "File"\n#~ msgstr[12] "Файлы"', 'msgstr[12]'],
]) {
  test(`--sync rejects ${kind} gettext plurals before writing any catalog`, () => {
    const before = `# translator\n${body}\n`;
    const p = pkg(`plural-${kind}`, {
      'src/main.ts': HEAD + 'export function main() { return t`Other`; }\n',
      'src/locales/ru.po': before,
    });
    const r = p.cli('src/main.ts', '--sync');
    assert.equal(p.read('src/locales/ru.po'), before);
    assert.equal(p.exists('src/locales/zh-Hans.po'), false);
    assert.equal(r.code, 1);
    assert.ok(r.lines.some(line => line.includes('ru.po:3:') && line.includes(`unsupported ${directive}`)), r.lines.join('\n'));
  });
}

test('both missing translation warning spellings normalize to warn', async () => {
  const { readConfig } = await import('../compiler/config.mjs');
  for (const missing of ['warn', 'warning', undefined]) {
    const p = pkg('missing-spelling', {}, { i18n: { missing } });
    assert.equal(readConfig(join(p.dir, 'package.json')).missing, 'warn');
  }
});

const translated = (p, file, str) => {
  const po = parsePo(p.read(file));
  for (const e of po.entries) e.str = str;
  p.write(file, writePo(po));
};

test('however a page is imported, its translations stay', () => {
  const page = (name) => HEAD + `export function ${name}() { return t\`${name}\`; }\n`;
  const p = pkg('import-forms', {
    'src/main.ts': HEAD + 'import { page } from "./page.js";\nexport function main() { return t`Main` + page(); }\n',
    'src/page.ts': page('page'),
    'src/logo.svg': '<svg/>',
    'src/plain.js': 'export {};\n',
  }, { i18n: { missing: 'warn' } });
  p.cli('src/main.ts', '--sync');
  translated(p, 'locales/zh-Hans.po', '译');
  const before = p.read('locales/zh-Hans.po');
  for (const form of [
    'import { page } from /* view */ "./page.js";',
    'import {\n  page,\n} from // the page\n  "./page.js";',
    'import { page } from "./page.ts";',
    'import { page } from "./page";',
    'import type { X } from "node:fs"; export { page } from "./page.js"; import * as again from\n"./page.js"; const page = again.page;',
    'const { page } = await import(/* later */ "./page.js");',
    'const { page } = await import(`./page.js`);',
    'new Worker(new URL("./page.ts", import.meta.url)); declare function page(): string;',
    'import "./logo.svg"; import raw from "./logo.svg?raw"; import "./plain.js"; import { page } from "./page.js";',
  ]) {
    p.write('src/main.ts', HEAD + form + '\nexport function main() { return t`Main` + page(); }\n');
    const r = p.cli('src/main.ts', '--sync', '--clean');
    assert.equal(r.code, 0, form + '\n' + r.lines.join('\n'));
    assert.equal(p.read('locales/zh-Hans.po'), before, form);
    assert.equal(p.cli('src/main.ts', '--i18n-check').code, 0, form);
  }
});

test('text that only looks like an import is not one', () => {
  const p = pkg('not-imports', {
    'src/main.ts': HEAD + '// import "./gone.js"\nconst text = `from "./gone.js"`;\nexport function main() { return t`Main` + text; }\n',
  }, { i18n: { missing: 'warn' } });
  const r = p.cli('src/main.ts', '--sync');
  assert.equal(r.code, 0, r.lines.join('\n'));
});

test('an import that cannot be followed stops --sync before any catalog changes', () => {
  const p = pkg('unresolved', {
    'src/main.ts': HEAD + 'import { page } from "./page.js";\nexport function main() { return t`Main` + page(); }\n',
    'src/page.ts': HEAD + 'export function page() { return t`Page`; }\n',
  }, { i18n: { missing: 'warn' } });
  p.cli('src/main.ts', '--sync');
  translated(p, 'locales/zh-Hans.po', '译');
  const before = p.read('locales/zh-Hans.po');
  for (const [form, message] of [
    ['import { page } from "./pge.js";', /^error I18N008: src\/main\.ts:2:22: '\.\/pge\.js' does not lead to a file/],
    ['declare const name: string;\nconst { page } = await import(name);', /^error I18N008: src\/main\.ts:3:31: import\(\) needs a constant string/],
  ]) {
    p.write('src/main.ts', HEAD + form + '\nexport function main() { return t`Main changed` + page(); }\n');
    for (const args of [['--sync'], ['--sync', '--clean'], ['--i18n-check']]) {
      const r = p.cli('src/main.ts', ...args);
      assert.equal(r.code, 1, args.join(' '));
      assert.match(r.lines[0], message);
      assert.equal(p.read('locales/zh-Hans.po'), before);
    }
  }
});

const PAGE = HEAD + 'export function page() { return t`Page`; }\n';
const mainOf = (specifier) => HEAD + `import { page } from ${JSON.stringify(specifier)};\nexport function main() { return t\`Main\` + page(); }\n`;
function withImports(p, imports) {
  p.write('package.json', JSON.stringify({ ...JSON.parse(p.read('package.json')), imports }));
}

test('a page imported through an alias keeps its translations', () => {
  const p = pkg('aliases', {
    'old/home.ts': 'export function page() { return "old"; }',
    'src/main.ts': mainOf('./pages/home.js'),
    'src/pages/home.ts': PAGE,
    'src/logo.svg': '<svg/>',
    'base/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["../src/*"], "home": ["../src/pages/home.ts"] } } }',
    'tsconfig.json': '{ "extends": "./base/tsconfig.json", "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
    'tsconfig.app.json': '{ "compilerOptions": { "composite": true, "paths": { "~/*": ["./gone/*", "./src/*"] } }, "include": ["src"] }',
  }, { i18n: { missing: 'warn' } });
  withImports(p, { '#page/*': './old/*', '#page/*.ts': './src/pages/*.ts', '#pages/*': './src/pages/*.ts', '#pages/internal/*': null, '#home': { node: './gone.js', default: './src/pages/home.js' }, '#db': '@typelith/db' });
  p.cli('src/main.ts', '--sync');
  translated(p, 'locales/zh-Hans.po', '译');
  const before = p.read('locales/zh-Hans.po');
  for (const specifier of ['#page/home.ts', '#pages/home', '#home', '@/pages/home.js', '@/pages/home', '~/pages/home.ts', 'home']) {
    p.write('src/main.ts', mainOf(specifier).replace('\n', '\nimport "@/logo.svg?raw"; import "#db"; import "node:fs"; import "some-package/sub";\n'));
    const r = p.cli('src/main.ts', '--sync', '--clean');
    assert.equal(r.code, 0, specifier + '\n' + r.lines.join('\n'));
    assert.equal(p.read('locales/zh-Hans.po'), before, specifier);
  }
  for (const specifier of ['#gone', '#pages/gone', '#pages/internal/x', '@/gone', '~/gone', '/src/pages/home.ts']) {
    p.write('src/main.ts', mainOf(specifier));
    const r = p.cli('src/main.ts', '--sync', '--clean');
    assert.equal(r.code, 1, specifier);
    assert.equal(r.lines[0], `error I18N008: src/main.ts:2:22: '${specifier}' does not lead to a file`);
    assert.equal(p.read('locales/zh-Hans.po'), before, specifier);
  }
});

test('a package keeps its own catalogs, also when paths leads to its source', () => {
  const p = pkg('own-name', {
    'src/main.ts': mainOf('@some/lib/page'),
    'lib/package.json': '{ "name": "@some/lib" }',
    'lib/page.ts': PAGE,
    'tsconfig.json': '{ "compilerOptions": { "paths": { "@some/lib/*": ["./lib/*"] } } }',
  }, { i18n: { missing: 'warn' } });
  const r = p.cli('src/main.ts', '--sync');
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.deepEqual(parsePo(p.read('locales/zh-Hans.po')).entries.map((e) => e.id), ['Main']);
});

test('--clean says how much it deletes, and where, before it writes', () => {
  const p = pkg('announce', { 'src/main.ts': HEAD + 'export function main() { return t`A` + t`B` + t`C`; }\n' }, { i18n: { missing: 'warn' } });
  p.cli('src/main.ts', '--sync');
  const before = p.read('locales/ru.po');
  p.write('src/main.ts', HEAD + 'export function main() { return t`A`; }\n');
  const seen = [];
  const r = run(['src/main.ts', '--sync', '--clean'], { cwd: p.dir, print: (line) => seen.push([line, p.read('locales/ru.po') === before]) });
  assert.deepEqual(seen.map(([line]) => line), r.lines);
  assert.deepEqual(seen.slice(0, 2), [
    ['info locales/zh-Hans.po: deleting 2 unused entries', true],
    ['info locales/ru.po: deleting 2 unused entries', true],
  ]);
  assert.ok(!p.cli('src/main.ts', '--sync', '--clean').lines.some((line) => line.includes('deleting')));
});

test('the command runs through the link a package manager makes', { skip: process.platform === 'win32' ? 'needs a symbolic link' : false }, () => {
  const p = pkg('bin', { 'src/main.ts': HEAD + 'export function main() { return t`Hello`; }\n' });
  const link = join(p.dir, 'lith-i18n');
  symlinkSync(fileURLToPath(new URL('../compiler/cli.mjs', import.meta.url)), link);
  const start = (...args) => spawnSync(process.execPath, [link, ...args], { cwd: p.dir, encoding: 'utf8' });
  assert.equal(start().status, 2);
  assert.match(start().stderr, /^usage: lith-i18n/);
  assert.equal(start('src/main.ts', '--i18n-check').status, 1);
  const done = start('src/main.ts', '--sync');
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /created \(1 new, 0 obsolete\)/);
});

test('a catalog whose last message is gone is still checked and synced; others are left alone', () => {
  const p = pkg('last', {
    'src/main.ts': HEAD + 'import { page } from "./inbox/page.js";\nexport function main() { return t`Hello` + page(); }\n',
    'src/inbox/page.ts': HEAD + 'export function page() { return t`Open`; }\n',
    'src/other/locales/zh-Hans.po': 'msgid "Kept"\nmsgstr "留"\n',
  });
  assert.equal(p.cli('src/main.ts', '--sync').code, 0);
  p.write('src/inbox/locales/zh-Hans.po', p.read('src/inbox/locales/zh-Hans.po').replace('msgid "Open"\nmsgstr ""', 'msgid "Open"\nmsgstr "打开"'));
  p.write('src/inbox/page.ts', 'export function page() { return "none"; }\n');
  const check = p.cli('src/main.ts', '--i18n-check');
  assert.equal(check.code, 1);
  assert.ok(check.lines.some((l) => /I18N007: src\/inbox\/locales\/zh-Hans.po is out of date \(0 new, 1 obsolete\)/.test(l)), check.lines.join('\n'));
  assert.equal(p.cli('src/main.ts', '--sync').code, 0);
  assert.match(p.read('src/inbox/locales/zh-Hans.po'), /#~ msgid "Open"\n#~ msgstr "打开"/);
  assert.equal(p.cli('src/main.ts', '--i18n-check').code, 0);
  const clean = p.cli('src/main.ts', '--sync', '--clean');
  assert.ok(clean.lines.includes('info src/inbox/locales/zh-Hans.po: deleting 1 unused entry'), clean.lines.join('\n'));
  assert.deepEqual(parsePo(p.read('src/inbox/locales/zh-Hans.po')).entries, []);
  assert.equal(p.read('src/other/locales/zh-Hans.po'), 'msgid "Kept"\nmsgstr "留"\n');
  assert.equal(p.cli('src/main.ts', '--i18n-check').code, 0);
});

test('a comment of several lines stays a comment', () => {
  const p = pkg('comment', { 'src/main.ts': HEAD + 'export function main() { return t({ message: "Hi", comment: "first\\nsecond\\r\\n\\nlast" }); }\n' });
  const r = p.cli('src/main.ts', '--sync');
  assert.equal(r.code, 0, r.lines.join('\n'));
  const text = p.read('src/locales/zh-Hans.po');
  assert.match(text, /\n#\. first\n#\. second\n#\.\n#\. last\n#: src\/main\.ts\nmsgid "Hi"\n/);
  assert.equal(p.cli('src/main.ts', '--sync').code, 0);
  assert.equal(p.read('src/locales/zh-Hans.po'), text);
  assert.equal(p.cli('src/main.ts', '--i18n-check').code, 0);
});

// The ICU subset (compiler/icu.mjs) and .po reading (src/po.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIcu, printIcu, placeholders, compileMessage, IcuError } from '../compiler/icu.mjs';
import { placeholderProblems } from '../src/icu.ts';
import { parsePo, writePo, PoError } from '../src/po.ts';

test('ICU: parse → print round trip', () => {
  for (const m of [
    'Hello {name}',
    'You have {count, plural, =0 {no messages} one {# message} other {# messages}}',
    '{host} invites {guests, plural, offset:1 =0 {nobody} =1 {{guest}} one {{guest} and # other} other {{guest} and # others}}',
    '{gender, select, female {her} male {his} other {their}}',
    'You finished {place, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}',
    'Total {n, number, integer} on {d, date, medium}',
    "It's '{'literal'}' and fine",
  ]) assert.equal(printIcu(parseIcu(m)), m, m);
});

test('ICU: quoting (DOUBLE_OPTIONAL)', () => {
  assert.deepEqual(parseIcu("It's"), [{ type: 'text', value: "It's" }]);
  assert.deepEqual(parseIcu("a '{b}' c"), [{ type: 'text', value: 'a {b} c' }]);
  assert.deepEqual(parseIcu("''"), [{ type: 'text', value: "'" }]);
  // { } in source text and # in a plural branch are quoted when written
  assert.equal(printIcu([{ type: 'text', value: 'a {b} #' }]), "a '{'b'}' #");
  assert.equal(printIcu([{ type: 'plural', name: 'n', ordinal: false, offset: 0, options: [{ key: 'other', value: [{ type: 'text', value: 'x # y' }] }] }]), "{n, plural, other {x '#' y}}");
  assert.equal(printIcu([{ type: 'text', value: "it's '{" }]), "it's '''{'");
  // Non-canonical spelling: parse then write gives the canonical form, and parsing that gives the same nodes
  const loose = "say ''hi'' it's";
  assert.deepEqual(parseIcu(printIcu(parseIcu(loose))), parseIcu(loose));
  assert.deepEqual(parseIcu("it's '''{'"), [{ type: 'text', value: "it's '{" }]);
  // Adjacent syntax characters and apostrophes go into one quoted run: print ∘ parse is idempotent and apostrophes do not multiply
  for (const s of [
    "{n, plural, other {'#''{'}}",
    "{n, plural, other {'#{'}}",
    "'{}'",
    "'{'''a",
    "'{''<'0>",
    "'{'''<a",
    "{n, plural, other {'{'''}}",
    "a''<b",
    "'''a",
    "''''''",
  ]) {
    const p1 = printIcu(parseIcu(s));
    const ast2 = parseIcu(p1);
    assert.deepEqual(ast2, parseIcu(s), `AST round trip: ${s} -> ${p1}`);
    assert.equal(printIcu(ast2), p1, `idempotent: ${s} -> ${p1}`);
  }
  assert.equal(printIcu(parseIcu("{n, plural, other {'#''{'}}")), "{n, plural, other {'#''{'}}");
  assert.equal(printIcu([{ type: 'plural', name: 'n', ordinal: false, offset: 0, options: [{ key: 'other', value: [{ type: 'text', value: '#{' }] }] }]), "{n, plural, other {'#{'}}");
});

test('ICU: syntax errors carry an offset', () => {
  const bad = [
    ['Hello {name', /expected/],
    ['Hello }', /unmatched/],
    ['{n, plural, one {x}}', /needs an 'other'/],
    ['{n, plural, single {x} other {y}}', /not a plural category/],
    ['{n, plural, one {x} one {y} other {z}}', /duplicate/],
    ['{n, currency}', /unknown argument type/],
    ['{n, number, money}', /not a number style/],
    ['{n, date, tiny}', /not a date style/],
    ["it's '{", /unterminated quote/],
    ['{a-b}', /expected '}'|not a placeholder/],
  ];
  for (const [m, re] of bad) {
    assert.throws(() => parseIcu(m), (e) => e instanceof IcuError && re.test(e.message) && typeof e.offset === 'number', m);
  }
});

test('ICU: placeholders and their kinds', () => {
  const p = placeholders(parseIcu('{a} {n, plural, one {{b}} other {{c, select, x {#} other {{d, date}}}}} {n} {e, number}'));
  assert.deepEqual([...p].map(([k, v]) => [k, [...v].sort()]), [['a', ['text']], ['n', ['number', 'text']], ['b', ['text']], ['c', ['select']], ['d', ['date']], ['e', ['number']]]);
});

/** A generated message function runs on Node (__f uses standard Intl). */
function run(message, locale, s, n, slotNames) {
  const slots = { s: new Map(slotNames.s.map((x, i) => [x, i])), n: new Map(slotNames.n.map((x, i) => [x, i])) };
  const { locals, body } = compileMessage(parseIcu(message), locale, slots);
  const __f = {
    pluralCategory: (l, v, ordinal) => new Intl.PluralRules(l, { type: ordinal ? 'ordinal' : 'cardinal' }).select(v),
    formatNumber: (l, v, style) => new Intl.NumberFormat(l, style === 'percent' ? { style: 'percent' } : style === 'integer' ? { maximumFractionDigits: 0 } : {}).format(v),
    formatDate: (l, v) => new Intl.DateTimeFormat(l, { timeZone: 'UTC' }).format(v),
  };
  // The output is TS (its only syntax is the non-null `!`); strip it and run as JS
  const js = (locals.join(' ') + ' return ' + body + ';').replace(/\]!/g, ']');
  return new Function('__f', 's', 'n', js)(__f, s, n);
}

test('ICU → TS: text, args, plural (exact before category), offset, select, ordinal, number', () => {
  const plural = '{count, plural, =1 {exactly one} one {# thing} other {# things}}';
  assert.equal(run(plural, 'en', [], [1], { s: [], n: ['count'] }), 'exactly one');
  assert.equal(run(plural, 'en', [], [2], { s: [], n: ['count'] }), '2 things');
  assert.equal(run(plural, 'en', [], [1000], { s: [], n: ['count'] }), '1,000 things');
  const ru = '{n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}';
  assert.deepEqual([1, 2, 5, 21, 1.5].map((v) => run(ru, 'ru', [], [v], { s: [], n: ['n'] })), ['1 файл', '2 файла', '5 файлов', '21 файл', '1,5 файла']);
  const offset = '{g, plural, offset:1 =0 {nobody} =1 {{guest}} one {{guest} and # other} other {{guest} and # others}}';
  assert.deepEqual([0, 1, 2, 3].map((v) => run(offset, 'en', ['Bob'], [v], { s: ['guest'], n: ['g'] })), ['nobody', 'Bob', 'Bob and 1 other', 'Bob and 2 others']);
  const nested = '{n, plural, one {{s, select, f {her # cat} other {their # cat}}} other {{s, select, f {her # cats} other {their # cats}}}}';
  assert.equal(run(nested, 'en', ['f'], [1], { s: ['s'], n: ['n'] }), 'her 1 cat');
  assert.equal(run(nested, 'en', ['x'], [3], { s: ['s'], n: ['n'] }), 'their 3 cats');
  const ord = '{p, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}';
  assert.deepEqual([1, 2, 3, 4, 11, 22].map((v) => run(ord, 'en', [], [v], { s: [], n: ['p'] })), ['1st', '2nd', '3rd', '4th', '11th', '22nd']);
  assert.equal(run('{p, number, percent} / {q, number, integer}', 'en', [], [0.25, 2.6], { s: [], n: ['p', 'q'] }), '25% / 3');
  // A number-only name written as {n} is formatted as a number for the locale
  assert.equal(run('{n} items', 'de', [], [1234.5], { s: [], n: ['n'] }), '1.234,5 items');
  assert.equal(run('', 'en', [], [], { s: [], n: [] }), '');
});

test('.po: entries, context, fuzzy, multi-line strings, escapes, obsolete entries', () => {
  const po = parsePo([
    'msgid ""',
    'msgstr ""',
    '"Language: zh-Hans\\n"',
    '',
    '#. comment for translators',
    '#: src/a.ts:3',
    'msgctxt "verb"',
    'msgid "Open"',
    'msgstr "打开"',
    'msgid "multi"',
    '"line"',
    'msgstr "多"',
    '"行\\n\\"引号\\""',
    '',
    '#, fuzzy',
    'msgid "Fuzzy"',
    'msgstr "模糊"',
    '',
    '#~ msgid "Old"',
    '#~ msgstr "旧"',
  ].join('\n'));
  assert.equal(po.header, 'Language: zh-Hans\n');
  assert.deepEqual(po.entries.map((e) => [e.context, e.id, e.str, e.fuzzy, e.line]), [
    ['verb', 'Open', '打开', false, 8],
    [undefined, 'multiline', '多行\n"引号"', false, 10],
    [undefined, 'Fuzzy', '模糊', true, 16],
  ]);
  assert.deepEqual(po.entries[0].extracted, ['comment for translators']);
  assert.deepEqual(po.entries[0].references, ['src/a.ts:3']);
});

test('a date is written {d, date}; the header\'s comments survive a rewrite', () => {
  const problems = (source, translation) => placeholderProblems(parseIcu(source), parseIcu(translation)).length;
  assert.deepEqual([['{d, date}', '{d}'], ['{d, date}', '{d, number}'], ['{n, number}', '{n, date}'], ['{d, date}', '{d, date}'], ['{n, number}', '{n}']].map(([a, b]) => problems(a, b) > 0), [true, true, true, false, false]);
  const text = '# Copyright\n#, fuzzy\nmsgid ""\nmsgstr ""\n"Language: ru\\n"\n\nmsgid "a"\nmsgstr "b"\n';
  assert.equal(writePo(parsePo(text)), text);
});

test('.po: errors carry the line', () => {
  assert.throws(() => parsePo('msgid "a"\nmsgstr "b"\nwhat is this'), (e) => e instanceof PoError && e.line === 3);
  assert.throws(() => parsePo('msgid "a"\n\nmsgid "b"\nmsgstr "c"'), (e) => e instanceof PoError && /without msgstr/.test(e.message));
  assert.throws(() => parsePo('msgid "a\\q"\nmsgstr ""'), (e) => e instanceof PoError && /escape/.test(e.message));
});

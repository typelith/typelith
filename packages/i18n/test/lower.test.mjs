// Differential test of the shared message core (src/lower.ts) and its two hosts: every message in the repo's .po catalogs plus a
// seeded corpus of ICU edge cases (select / plural / selectordinal nesting, offset, =N, #, apostrophe escapes, whitespace, tags).
// The Web host's code (compiler/icu.mjs) is run against a direct ICU interpreter; the native host (src/lith-macro.ts finalize) must
// accept exactly the same messages, build verified TIR for them, and fail with the same error on the same broken slot maps.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { parseIcu, printIcu, slotsOf, IcuError, TAG_OPEN, TAG_MID, TAG_CLOSE } from '../src/icu.ts';
import { parsePo } from '../src/po.ts';
import { compileMessage } from '../compiler/icu.mjs';
import { finalize as written } from '../src/lith-macro.ts';
import { messageKey } from '../src/message.ts';
import { finalizeDefinition } from '../../compiler/src/hir/macro/define.ts';
import { segment, T } from '../../compiler/test/support/macro-segment.mjs';

const finalize = finalizeDefinition(written);

const LITH = fileURLToPath(new URL('../../../', import.meta.url));
const CATALOGS = [
  'tests/lapis/traces/i18n/locales/ru.po', 'tests/lapis/traces/i18n/locales/zh-Hans.po',
  'packages/i18n/test/fixtures/basic/src/locales/ru.po', 'packages/i18n/test/fixtures/basic/src/locales/zh-Hans.po',
  'packages/i18n/test/fixtures/basic/src/sub/locales/zh-Hans.po',
];
const LOCALES = ['en', 'ru', 'ar', 'zh-Hans'];

function rng(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { int: (n) => Math.floor(next() * n), pick: (xs) => xs[Math.floor(next() * xs.length)], chance: (p) => next() < p };
}
const TEXT = ['a', 'Hello', ' ', 'é 中文', '\n', "'", "''", "'{'", "'}'", "'{x}'", "'#'", "'<0>'", "'|'", '#', '|', '<', "it's", ',', "'''", 'a < b'];
const NAMES = ['a', 'count', 'n', 'name', '0', 'x_y', '$v', 'g'];
const WS = ['', ' ', '\n', '\t '];
function icu(r, depth = 0, tags = { n: 0 }) {
  let out = '';
  for (let i = r.int(4) + (depth === 0 ? 1 : 0); i > 0; i--) {
    const w = () => r.pick(WS);
    const roll = r.int(depth > 2 ? 3 : 10);
    if (roll <= 2) out += r.pick(TEXT);
    else if (roll === 3) out += `{${w()}${r.pick(NAMES)}${w()}}`;
    else if (roll === 4) out += `{${r.pick(NAMES)},${w()}number${r.chance(0.6) ? `, ${r.pick(['integer', 'percent', 'compact'])}` : ''}}`;
    else if (roll === 5) out += `{${r.pick(NAMES)}, date${r.chance(0.6) ? `,${w()}${r.pick(['short', 'medium', 'long', 'full'])}` : ''}}`;
    else if (roll === 6) {
      const keys = ['male', 'female', 'x-1', 'a_b'].filter(() => r.chance(0.5));
      out += `{${r.pick(NAMES)}${w()},${w()}select,${w()}${[...keys, 'other'].map((k) => `${k}${w()}{${icu(r, depth + 1, tags)}}`).join(w() || ' ')}}`;
    } else if (roll <= 8) {
      const keys = [...['zero', 'one', 'two', 'few', 'many'].filter(() => r.chance(0.35)), ...['=0', '=1', '=-2', '=1.5', '=12'].filter(() => r.chance(0.15)), 'other'];
      if (r.chance(0.5)) keys.reverse();
      const offset = r.chance(0.25) ? `offset:${r.pick(['1', '2', '10'])}${w() || ' '}` : '';
      out += `{${r.pick(NAMES)}, ${r.chance(0.3) ? 'selectordinal' : 'plural'},${w()}${offset}${keys.map((k) => `${k}${w()}{${icu(r, depth + 1, tags)}}`).join(w() || ' ')}}`;
    } else {
      const idx = tags.n++;
      out += r.chance(0.4) ? `<${idx}/>` : `<${idx}>${icu(r, depth + 1, tags)}</${idx}>`;
    }
  }
  return out;
}

function corpus() {
  const out = [];
  for (const f of CATALOGS) for (const e of parsePo(readFileSync(join(LITH, f), 'utf8')).entries) out.push(e.id, ...(e.str ? [e.str] : []));
  const repo = out.length;
  const r = rng(0x16);
  for (let i = 0; i < 2500; i++) out.push(icu(r));
  // Messages that are not ICU (a catalog's deliberately broken entry, a quote that swallows a brace) are the parser's tests.
  const messages = [];
  for (const s of out) {
    try { messages.push([s, parseIcu(s)]); } catch (e) { if (!(e instanceof IcuError)) throw e; }
  }
  return { messages, repo, total: out.length };
}

// The runtime the generated code calls, observable in the result.
const F = {
  formatNumber: (l, x, style) => `N(${l}|${x}|${style})`,
  formatDate: (l, x, style) => `D(${l}|${x}|${style})`,
  pluralCategory: (l, x, ordinal) => new Intl.PluralRules(l, { type: ordinal ? 'ordinal' : 'cardinal' }).select(x),
};

/** What a message means, read straight off the ICU nodes. */
function interpret(nodes, locale, si, ni, s, n, pound) {
  let out = '';
  for (const node of nodes) {
    switch (node.type) {
      case 'text': out += node.value; break;
      case 'pound': out += F.formatNumber(locale, pound, ''); break;
      case 'arg': out += si.has(node.name) ? s[si.get(node.name)] : F.formatNumber(locale, n[ni.get(node.name)], ''); break;
      case 'number': out += F.formatNumber(locale, n[ni.get(node.name)], node.style); break;
      case 'date': out += F.formatDate(locale, n[ni.get(node.name)], node.style); break;
      case 'select': {
        const v = s[si.get(node.name)];
        out += interpret((node.options.find((o) => o.key === v && o.key !== 'other') ?? node.options.find((o) => o.key === 'other')).value, locale, si, ni, s, n, pound);
        break;
      }
      case 'plural': {
        const v = n[ni.get(node.name)];
        const inner = v - node.offset;
        const category = F.pluralCategory(locale, inner, node.ordinal);
        const o = node.options.find((x) => x.key.startsWith('=') && Number(x.key.slice(1)) === v) ?? node.options.find((x) => x.key === category) ?? node.options.find((x) => x.key === 'other');
        out += interpret(o.value, locale, si, ni, s, n, inner);
        break;
      }
      case 'tag': out += TAG_OPEN + node.index + TAG_MID + (node.children ? interpret(node.children, locale, si, ni, s, n, pound) : '') + TAG_CLOSE; break;
    }
  }
  return out;
}

const indexOf = (names) => new Map(names.map((x, i) => [x, i]));
const S_VALUES = [['male', 'female', 'x-1', 'other', '', 'a_b', 'zz'], ['female', 'a_b', 'male']];
const N_VALUES = [[0, 1, 2, 3, 5, 11, 21, 1.5, -2, 12, 100, 1000], [1, 12, -2, 0, 22, 4, 1.5, 101]];

test('Web catalog code computes what the ICU message means, in every locale and for every value', () => {
  const { messages } = corpus();
  let checked = 0;
  for (const [src, nodes] of messages) {
    const slots = slotsOf(nodes);
    const si = indexOf(slots.s), ni = indexOf(slots.n);
    for (const locale of LOCALES) {
      const { locals, body } = compileMessage(nodes, locale, { s: si, n: ni });
      const fn = new Function('s', 'n', '__f', `${locals.join(' ')} return ${body};`.replace(/\]!/g, ']'));
      for (let k = 0; k < 4; k++) {
        const s = slots.s.map((_, i) => S_VALUES[k % 2][(i + k) % S_VALUES[k % 2].length]);
        const n = slots.n.map((_, i) => N_VALUES[k % 2][(i * 3 + k) % N_VALUES[k % 2].length]);
        assert.equal(fn(s, n, F), interpret(nodes, locale, si, ni, s, n, undefined), `${locale}: ${src}`);
        checked++;
      }
    }
  }
  assert.ok(checked > 20000, `checked ${checked}`);
});

function nativeCatalog(records, translate) {
  const f = segment('@typelith/i18n:$finalize');
  const { tt, declare, s, n, u, v } = f;
  const strings = tt.internArray(s, true), numbers = tt.internArray(n, true);
  declare('@typelith/i18n:src/internal.ts', {
    formatNumber: [s, s, n, s], formatDate: [s, s, n, s], pluralCategory: [s, s, n, tt.internPrimitive(T.TY_BOOLEAN)],
    register: [v, strings, n, u], registerKeys: [v, strings],
  });
  const collections = records.map(({ id, slots }) => {
    const key = messageKey('default', undefined, id);
    const translations = Object.fromEntries(translate.map((l) => [l, id]));
    return { namespace: 'i18n', key, payload: JSON.stringify({ key, catalog: 'default', id, slots, translations }) };
  });
  return f.run(finalize, T.NO_NODE, { collections, options: { sourceLocale: 'en', locales: LOCALES }, project: { dir: '', dev: true, locales: LOCALES, rooted: (p) => p, readText: () => undefined } });
}

/** The most `#` in one plural branch (counting every select branch and tag inside it, not nested plurals). */
function poundUses(nodes) {
  let most = 0;
  const walk = (list) => {
    let here = 0;
    for (const n of list) {
      if (n.type === 'pound') here++;
      else if (n.type === 'select') for (const o of n.options) here += walk(o.value);
      else if (n.type === 'tag' && n.children) here += walk(n.children);
      else if (n.type === 'plural') {
        for (const o of n.options) {
          const branch = walk(o.value);
          most = Math.max(most, branch);
        }
      }
    }
    return here;
  };
  walk(nodes);
  return most;
}

test('printIcu ∘ parseIcu is idempotent and AST-preserving over the full S-16 corpus', () => {
  const { messages } = corpus();
  assert.ok(messages.length > 1500, `messages: ${messages.length}`);
  for (const [src, ast1] of messages) {
    const p1 = printIcu(ast1);
    const ast2 = parseIcu(p1);
    assert.deepEqual(ast2, ast1, `AST mismatch: ${src} -> ${p1}`);
    const p2 = printIcu(ast2);
    assert.equal(p2, p1, `not idempotent: ${src} -> ${p1} -> ${p2}`);
  }
});

test('native finalize builds verified TIR for every message the Web host compiles', () => {
  const { messages } = corpus();
  assert.ok(messages.length > 1500, `messages: ${messages.length}`);
  for (let i = 0; i < messages.length; i += 50) {
    const records = messages.slice(i, i + 50).map(([id, nodes]) => ({ id, slots: slotsOf(nodes) }));
    assert.deepEqual(nativeCatalog(records, ['ru', 'ar']).diagnostics, []);
  }
});

test('native finalize: a plural branch with two or more # builds verified TIR', () => {
  const { messages } = corpus();
  const shared = messages.filter(([, nodes]) => poundUses(nodes) > 1);
  assert.ok(shared.length > 20, `shared: ${shared.length}`);
  const explicit = [
    '{n, plural, other {# of #}}',
    '{n, plural, offset:1 one {# of #} other {# + # + #}}',
    '{n, plural, other {{g, select, a {#} other {#}}}}',
    '{a, plural, other {# and {b, plural, other {# of #}} and #}}',
  ].map((id) => [id, parseIcu(id)]);
  for (const [id, nodes] of [...explicit, ...shared]) {
    assert.deepEqual(nativeCatalog([{ id, slots: slotsOf(nodes) }], ['ru', 'ar']).diagnostics, [], id);
  }
});

test('broken slot maps: both hosts reject the same messages with the same error', () => {
  const { messages } = corpus();
  let failures = 0;
  for (const [id, nodes] of messages.slice(0, 1200)) {
    const ok = slotsOf(nodes);
    if (ok.s.length === 0 && ok.n.length === 0) continue;
    // move one name to the other kind of slot
    const slots = ok.s.length ? { s: ok.s.slice(1), n: [...ok.n, ok.s[0]] } : { s: [...ok.s, ok.n[0]], n: ok.n.slice(1) };
    let web;
    try { compileMessage(nodes, 'ru', { s: indexOf(slots.s), n: indexOf(slots.n) }); } catch (e) { web = e.message; }
    let native;
    try { nativeCatalog([{ id, slots }], ['ru']); } catch (e) { native = e.message; }
    assert.equal(native, web, id);
    if (web !== undefined) failures++;
  }
  assert.ok(failures > 100, `rejected ${failures}`);
});

// @lith-internals
// The class pipeline: arrays, compile-time literals, conflicts, atomic web CSS, theme scales and arbitrary values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { transform, TransformError, CollectionError } from '../dist/lapis-compiler/src/transform.js';
import { webAtoms } from '../dist/lapis-compiler/src/css.js';
import { StyleRegistry, UiClassConflictError, UiStyleError, propertyBits, onlyBit, conditionKey, mergeProps, FIELDS, BIT, BIT2, BIT4, fontFamilyField, CURSOR, webOf } from '../dist/lapis-compiler/src/style.js';
import { tableRecords } from './support/style-table.mjs';
import { readFileSync } from 'node:fs';
import { parseTheme, parseColor as themeColor, ThemeError } from '../dist/lapis-compiler/src/theme.js';
import { parseColor as styleColor } from '../dist/lapis-compiler/src/style-props.js';
import { lapis, T, macro, contributions } from './support/lapis-segment.mjs';
import { createContext, nativeModule } from './support/native-module.mjs';
import { assertTargetRejected } from './support/transform-options.mjs';
const head = 'import {View,Text} from "@lapisui/core";';
function tx(body, ctx = createContext()) {
  const result = transform({ file: 'c.tsx', text: head + body, options: { theme: ctx.theme } });
  ctx.add(result.collections);
  return result;
}

// The typed macro owns native validation. Its requirement locations are
// module keys and byte offsets (line 0), not line/column pairs from the Web parser.
function viewClass(value, theme) {
  const f = lapis('app:c.tsx');
  const expr = typeof value === 'string' ? f.str(value) : value(f);
  const site = f.w.withPosOrigin(42, T.NO_NODE, () => f.jsx('@lapisui/core:src/dom/elements.ts#View', { class: expr }));
  const project = { dev: false, dir: '/app', locales: ['en'], readText: file => file === '/app/lith.theme.ts' ? theme : undefined };
  const { diagnostics } = f.run(macro, site, { project });
  return { diagnostics, entries: contributions(f.w) };
}

function classContext(literal, theme) {
  const { diagnostics, entries } = viewClass(literal, theme);
  assert.deepEqual(diagnostics, []);
  const ctx = createContext(theme && parseTheme(theme));
  ctx.add(entries);
  return ctx;
}

test('class arrays: literal elements resolve at compile time, conditions stay runtime and the output does not depend on the context', () => {
  const ctx = createContext();
  const body = 'const v=<View class={["px-4 py-2", active.value && "bg-blue-600", sm ? "text-sm" : "text-base", [nested.value ?? "rounded", ...extra]] as const}/>;';
  const native = tx(body, ctx).code;
  assert.equal(tx(body, createContext()).code, native);
  assertTargetRejected();
  assert.match(native, /get "class"\(\)/);
  assert.match(native, /"px-4 py-2", active\.value && "bg-blue-600"/);
  const { diagnostics, entries } = viewClass(({ b, tt, s, str, input }) => {
    const array = tt.internArray(s);
    return b.arrayLit(array, [
      str('px-4 py-2'),
      b.logical(s, T.LOP_AND, input('active', s), str('bg-blue-600')),
      b.cond(s, input('sm', tt.internPrimitive(T.TY_BOOLEAN)), str('text-sm'), str('text-base')),
      b.arrayLit(array, [b.logical(s, T.LOP_NULLISH, input('nested', s), str('rounded'))]),
    ]);
  });
  assert.deepEqual(diagnostics, []);
  ctx.add(entries);
  for (const literal of ['px-4 py-2', 'bg-blue-600', 'text-sm', 'text-base', 'rounded']) assert.equal(ctx.literals.get(literal), ctx.reg.ids.get(literal), literal);
  const module = nativeModule(ctx);
  assert.match(module, /registerClassLiterals\(\["px-4 py-2", "bg-blue-600", "text-sm", "text-base", "rounded"\], \[\d+, \d+, \d+, \d+, \d+\]\);/);
  assert.ok(module.indexOf('registerClasses(') < module.indexOf('registerClassLiterals('));
  // unknown classes inside arrays and branches still point at the literal
  const bad = viewClass(({ b, tt, w, s, str, input }) => b.arrayLit(tt.internArray(s), [
    str('p-2'), b.logical(s, T.LOP_AND, input('on', s), w.withPosOrigin(68, T.NO_NODE, () => str('nope-3'))),
  ]));
  assert.deepEqual(bad.diagnostics.map(d => [d.moduleKey, d.pos]), [['app:c.tsx', 68]]);
  assert.match(bad.diagnostics[0].message, /'nope-3'/);
  const object = viewClass(({ object, input, tt }) => object({ 'p-2': input('on', tt.internPrimitive(T.TY_BOOLEAN)) }));
  assert.match(object.diagnostics[0].message, /object form is not supported/);
  // a component's class literal is checked too: it lands on one of the component's elements
  assert.throws(() => tx('function Badge(props:{class?:string}){return <View class={["px-2", props.class]}/>;}const b=<Badge class="p-2 p-4"/>;'), /conflicts with 'p-2'/);
  assert.doesNotThrow(() => tx('function Badge(props:{class?:string}){return <View class={["px-2", props.class]}/>;}const b=<Badge class="px-4"/>;'));
});

test('conflicts inside one literal are compile errors; refinements, variants and separate array elements are not', () => {
  for (const literal of ['p-2 p-4', 'text-sm text-base', 'pl-2 p-4', 'pl-2 px-4', 'bg-red-500 bg-blue-500', 'hover:bg-red-500 hover:bg-blue-500', 'border border-2', 'flex hidden', 'p-2 p-2']) {
    assert.throws(() => tx(`const v=<View class="${literal}"/>;`), e => e instanceof TransformError && /conflicts with/.test(e.message) && /later array element/.test(e.message), literal);
  }
  assert.throws(() => tx('const v=<View class="text-sm text-base"/>;'), /class 'text-base' conflicts with 'text-sm' .*both set font-size/);
  const f = lapis();
  const style = f.call('@lapisui/core:src/host/native/session.ts#styleOf', f.n, [f.str('m-1 m-2')]);
  assert.match(f.run(macro, style).diagnostics[0].message, /conflicts with 'm-1'/);
  for (const literal of ['p-4 pl-2', 'inset-0 top-2', 'flex-1 basis-0', 'truncate whitespace-normal', 'hover:bg-blue-500 bg-red-500', 'sm:p-2 p-4', 'px-4 py-2', 'group group/row', 'text-sm leading-6', 'border border-red-500', 'dark:bg-black bg-white']) {
    assert.doesNotThrow(() => tx(`const v=<View class="${literal}"/>;`), literal);
  }
  assert.doesNotThrow(() => tx('const v=<View class={["p-2", big.value && "p-4", "text-sm", "text-base"]}/>;'));
  const reg = new StyleRegistry();
  assert.throws(() => reg.checkLiteral('w-4 size-8'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('nope'), UiStyleError);
  assert.deepEqual(propertyBits(reg.token('px-4', 'px-4')[0].props), ['padR', 'padL']);
  assert.deepEqual(propertyBits(onlyBit(reg.token('px-4', 'px-4')[0].props, 'padL')), ['padL']);
  assert.notEqual(conditionKey(reg.token('hover:p-1', 'x')[0]), conditionKey(reg.token('p-1', 'x')[0]));
});

test('web atoms: one class per (variants, property, value), keyed like the native merge, content-named and deduplicated', () => {
  const ctx = createContext();
  tx('const v=<View class={["p-4 pl-2", "px-8", "pl-4 hover:bg-blue-500 bg-red-500 group text-sm leading-6"]}/>;', ctx);
  const { table } = webAtoms(ctx);
  const keys = token => table[token].filter((_, i) => i % 2 === 0), atoms = token => table[token].filter((_, i) => i % 2 === 1);
  assert.equal(table['p-4'].length, 8);
  assert.equal(table['px-8'].length, 4);
  // px-8 overrides exactly the left/right keys of p-4; pl-* shares p-4's left key
  assert.deepEqual(keys('px-8'), [keys('p-4')[1], keys('p-4')[3]]);
  assert.deepEqual(keys('pl-2'), [keys('p-4')[3]]);
  // the same declaration from different classes is one atom
  assert.equal(atoms('pl-4')[0], atoms('p-4')[3]);
  // hover:bg and bg do not share a key
  assert.notEqual(keys('hover:bg-blue-500')[0], keys('bg-red-500')[0]);
  // group markers keep their literal name (selectors refer to it)
  assert.equal(table.group[1], 'group');
  const css = ctx.cssModule();
  for (const name of atoms('p-4')) assert.match(css, new RegExp('\\.' + name + '\\{padding-'));
  assert.match(css, /\.l[0-9a-z]+:where\(:hover\)\{background-color:var\(--color-blue-500, #3b82f6ff\)\}/);
  // leading-* follows text-* at the same rank, so its line-height wins like the native merge
  const font = css.indexOf(atoms('text-sm')[0]), leading = css.indexOf(atoms('leading-6')[0]);
  assert.ok(font >= 0 && leading > font);
  // no rule names a Tailwind class any more
  assert.doesNotMatch(css, /\.p-4|\.px-8|\.bg-red-500/);
  assert.equal(webAtoms(ctx).table['p-4'].join(), table['p-4'].join());
  const module = ctx.webModule();
  assert.match(module, /^import \{ registerWebClasses \} from "@lapisui\/core\/compiler-runtime";\nregisterWebClasses\(\{.*"px-8":\[/s);
  assert.match(module, /, true\);\n$/);
  assert.match(ctx.webModule('@lapisui/core/compiler-runtime', { dev: false }), /, false\);\n$/);
  // without an explicit dev the bundler's production flag decides
  const saved = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production'; assert.match(ctx.webModule(), /, false\);\n$/);
    process.env.NODE_ENV = 'development'; assert.match(ctx.webModule(), /, true\);\n$/);
  } finally { if (saved === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = saved; }
});

test('web atoms: shadow-lg / xl / 2xl and the full Tailwind v3 palette', () => {
  const ctx = createContext();
  tx('const v=<View class={["shadow-none", "shadow-xs", "shadow-sm", "shadow-md", "shadow-lg", "shadow-xl", "shadow-2xl", "bg-orange-500 text-fuchsia-700 border-stone-300"]}/>;', ctx);
  const css = ctx.cssModule();
  // the browser draws Tailwind's layers exactly (native keeps the first one)
  const { table } = webAtoms(ctx);
  for (const [scale, value] of Object.entries({
    none: '0 0 #0000',
    xs: '0 1px 1px #0000000d',
    sm: '0 1px 2px #0000000d',
    md: '0 4px 6px -1px #0000001a, 0 2px 4px -2px #0000001a',
    lg: '0 10px 15px -3px #0000001a, 0 4px 6px -4px #0000001a',
    xl: '0 20px 25px -5px #0000001a, 0 8px 10px -6px #0000001a',
    '2xl': '0 25px 50px -12px #00000040',
  })) {
    const atom = table['shadow-' + scale][1];
    assert.ok(css.includes('.' + atom + '{--lapis-shadow:var(--shadow-' + scale + ',' + value + ');box-shadow:'), scale);
  }
  assert.match(css, /background-color:var\(--color-orange-500, #f97316ff\)/);
  assert.match(css, /color:var\(--color-fuchsia-700, #a21cafff\)/);
  assert.match(css, /border-color:var\(--color-stone-300, #d6d3d1ff\)/);
});

test('theme colors: rgb() percentage channels are fractions of 255', () => {
  assert.equal(themeColor('rgb(100% 0% 0%)'), 0xff0000ff);
  assert.equal(themeColor('rgb(0%, 50%, 100%)'), 0x0080ffff);
  assert.equal(themeColor('rgba(100% 100% 100% / 50%)'), 0xffffff80);
  // number channels and hsl() percentages are unchanged
  assert.equal(themeColor('rgb(255 0 0)'), 0xff0000ff);
  assert.equal(themeColor('hsl(0 100% 50%)'), 0xff0000ff);
});

test('style literals parse colors with the runtime parser (CR 2.2c: one grammar, compile-time undefined on failure)', () => {
  for (const [source, value] of [['transparent', 0], ['black', 255], ['#AbC', 0xaabbccff], ['#abcd', 0xaabbccdd], ['#12345678', 0x12345678], ['rgb(100% 0% 0% / 50%)', 0xff000080], ['rgb(1, 2, 3)', 0x010203ff]]) assert.equal(styleColor(source), value, source);
  for (const source of ['#1', '#ggg', 'red', 'rgb(1 2)', 'rgb(-1 2 3)', 'rgb(256 0 0)', 'rgba(0,0,0,2)', 'rgb(1x 2 3)', 'rgb(. 2 3)', 'rgb(1 2 3']) assert.equal(styleColor(source), undefined, source);
});

test('native styles module: the class mode follows the build (release by default, dev with --dev)', () => {
  const ctx = createContext();
  tx('const v=<View class={["p-4 pl-2", big && "px-8"]}/>;', ctx);
  assert.match(nativeModule(ctx), /registerClasses\(.*\);\nregisterClassMode\(false\);\n/s);
  assert.match(nativeModule(ctx, { unknownClass: 'warn' }), /\nregisterClassMode\(true\);\n/);
});

test('theme names are scales, theme values are CSS variables, arbitrary values work and CSS variables are rejected', () => {
  const theme = parseTheme('export default { colors: { "brand-500": "#0ea5e9", surface: { light: "#ffffff", dark: "#111827" } }, spacing: { gutter: 18 } };\n');
  const ctx = createContext(theme);
  tx('const v=<View class={["bg-brand-500 text-surface p-gutter m-[13px] border-[#123456] ring-[#abc] outline-[#11223344]", "bg-[#123456]/50"]}/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{background-color:var\(--color-brand-500, #0ea5e9ff\)\}/);
  assert.match(css, /\{color:var\(--color-surface, #ffffffff\)\}/);
  assert.match(css, /\{padding-top:var\(--spacing-gutter, 18px\)\}/);
  assert.match(css, /\{margin-left:13px\}/);
  assert.match(css, /\{border-color:#123456ff\}/);
  assert.match(css, /--lapis-ring-color:#aabbccff/);
  assert.match(css, /\{outline-color:#11223344\}/);
  assert.match(css, /\{background-color:#1234567f\}|\{background-color:#12345680\}/);
  assert.match(css, /--color-brand-500:#0ea5e9ff/);
  assert.equal(ctx.reg.token('bg-[#123456]', 'x')[0].props.bg, 0x123456ff);
  assert.equal(ctx.reg.token('text-[#abc]', 'x')[0].props.color, 0xaabbccff);
  for (const bad of ['bg-(--x)', 'p-[var(--gap)]', 'text-(--brand)']) assert.throws(() => tx(`const v=<View class="${bad}"/>;`, createContext(theme)), /CSS variable values are not supported/, bad);
  assert.throws(() => tx('const v=<View class="bg-[#12345]"/>;'), /'bg-\[#12345\]'/);
});

test('one semantic color atom follows both schemes and shares the override key with concrete colors', () => {
  const theme = parseTheme('export default { colors: { surface: { light: "#ffffff", dark: "#111827" } } };\n');
  const ctx = createContext(theme);
  tx('const v=<View class={["bg-surface", "bg-red-500"]}/>;', ctx);
  const { table } = webAtoms(ctx);
  assert.equal(table['bg-surface'].length, 2);
  assert.equal(table['bg-surface'][0], table['bg-red-500'][0]);
  const css = ctx.cssModule();
  const selector = '.' + table['bg-surface'][1] + '{';
  assert.equal(css.split(selector).length - 1, 1);
  assert.ok(css.includes(selector + 'background-color:var(--color-surface, #ffffffff)}'));
  assert.match(css, /:root\[data-lapis-color-scheme=light\]\{[^}]*--color-surface:#ffffffff/);
  assert.match(css, /:root\[data-lapis-color-scheme=dark\]\{[^}]*--color-surface:#111827ff/);
});

test('both color schemes are compiled; Theme.setColorScheme selects one with a root attribute, no runtime subscription', () => {
  const theme = parseTheme('export default { colors: { surface: { light: "#ffffff", dark: "#111827" } } };\n');
  const ctx = createContext(theme);
  tx('const v=<View class="bg-surface dark:text-surface"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /@container style\(--lapis-color-scheme: dark\)\{\.l[0-9a-z]+\{color:var\(--color-surface, #ffffffff\)\}\}/);
  // system: the media query; explicit settings: the attribute rules come later and are more specific
  const media = css.indexOf('@media(prefers-color-scheme:dark){:root{--lapis-color-scheme:dark;');
  const light = css.indexOf(':root[data-lapis-color-scheme=light]{--lapis-color-scheme:light;');
  const dark = css.indexOf(':root[data-lapis-color-scheme=dark]{--lapis-color-scheme:dark;');
  assert.ok(media >= 0 && light > media && dark > media, css.slice(0, 400));
  assert.match(css.slice(light), /^[^}]*--color-surface:#ffffffff/);
  assert.match(css.slice(dark), /^[^}]*--color-surface:#111827ff/);
});

// P-04: class constants are validated at build time, not at the first release screen.
const bad = 'focus-visible:-outline-offset-2';
const clsHead = 'import { cls, View, type ClassValue } from "@lapisui/core";\n';
test('cls() validates ClassValue initializers at build time (P-04)', () => {
  // Web collects candidate words. Native validation runs on cls calls, so
  // provide their typed arguments explicitly, including the initializer shapes
  // that used to be selected by a ClassValue annotation alone.
  function check(body, args, literal) {
    const text = clsHead + body;
    const web = transform({ file: 'k.tsx', text });
    assert.equal(web.code, text);
    const f = lapis('app:k.tsx');
    const { w, b, tt, s, str, input } = f;
    const pos = text.indexOf(JSON.stringify(literal));
    assert.ok(pos > 0);
    const node = w.withPosOrigin(pos, T.NO_NODE, () => str(literal));
    const list = elems => b.arrayLit(tt.internArray(s), elems);
    const on = input('on', tt.internPrimitive(T.TY_BOOLEAN));
    const site = f.call('@lapisui/core:src/styling/class.ts#cls', s, args({ b, s, str, list, on, node, input }));
    const { diagnostics } = f.run(macro, site);
    return { web, entries: contributions(w), diagnostics, pos };
  }
  for (const [body, literal, args] of [
    [`export const A = cls("p-2", "${bad}");`, bad, ({ str, node }) => [str('p-2'), node]],
    [`export const A: ClassValue = cls("text-sm ${bad}");`, 'text-sm ' + bad, ({ node }) => [node]],
    [`export const A: ClassValue = cls(["p-2", on.value && "${bad}"]);`, bad,
      ({ b, s, list, str, on, node }) => [list([str('p-2'), b.logical(s, T.LOP_AND, on, node)])]],
    [`export const A: readonly ClassValue[] = [cls(["p-2", "${bad}"])];`, bad, ({ list, str, node }) => [list([str('p-2'), node])]],
    [`export const A: ClassValue = cls(on.value ? "p-2" : "${bad}");`, bad,
      ({ b, s, str, on, node }) => [b.cond(s, on, str('p-2'), node)]],
  ]) {
    const { web, diagnostics, pos } = check(body, args, literal);
    assert.ok(web.collections.some(c => c.kind === 'candidates' && c.words.includes(bad)), body);
    assert.deepEqual(diagnostics.map(d => [d.moduleKey, d.pos]), [['app:k.tsx', pos]], body);
    assert.match(diagnostics[0].message, /unknown or unsupported Tailwind class 'focus-visible:-outline-offset-2'/, body);
  }
  for (const body of ['export const A: ClassValue = cls("p-2 p-4");', 'export const A = cls("p-2 p-4");']) {
    const { diagnostics, pos } = check(body, ({ node }) => [node], 'p-2 p-4');
    assert.deepEqual(diagnostics.map(d => d.pos), [pos]);
    assert.match(diagnostics[0].message, /conflicts with 'p-2'/);
  }
  const ctx = createContext();
  for (const result of [
    check('export const A = cls("px-4 py-2", sm.value && "text-sm", other);',
      ({ node, b, s, str, on, input }) => [node, b.logical(s, T.LOP_AND, on, str('text-sm')), input('other', s)], 'px-4 py-2'),
    check('export const B: ClassValue = cls(["bg-blue-600"]);', ({ list, node }) => [list([node])], 'bg-blue-600'),
  ]) {
    assert.deepEqual(result.diagnostics, []);
    ctx.add(result.entries);
  }
  for (const literal of ['px-4 py-2', 'text-sm', 'bg-blue-600']) assert.ok(ctx.literals.has(literal), literal);
  for (const text of [
    clsHead + 'export const MESSAGE = "hello world nope-3"; const x: string = "nope-3";',
    'type ClassValue = string; export const A: ClassValue = "nope-3";',
  ]) {
    const result = transform({ file: 'k.ts', text });
    assert.equal(result.code, text);
    assert.deepEqual(result.collections.filter(c => c.kind === 'class'), []);
  }
});

test("min-* and max-* take fractions, as w-* and h-* do", () => {
  const reg = new StyleRegistry(), props = cls => reg.token(cls, cls)[0].props, pct = props("w-1/2").wMode;
  assert.deepEqual([props("max-h-3/4").maxH, props("max-h-3/4").maxHMode], [0.75, pct]);
  assert.deepEqual([props("max-w-1/2").maxW, props("max-w-1/2").maxWMode], [0.5, pct]);
  assert.deepEqual([props("min-w-1/3").minW, props("min-h-2/3").minHMode], [1 / 3, pct]);
  assert.deepEqual(props("max-h-3/4"), props("max-h-[75%]"));
  for (const bad of ["max-h-4/3", "min-w-1/13", "max-w-0/2"]) assert.throws(() => reg.token(bad, bad), UiStyleError);
});

// Tailwind v4 numeric spacing, negative margins, arbitrary radii: one record on all targets.
test('spacing takes any number x 4px (rem), margins can be negative, rounded takes [N unit]', () => {
  const reg = new StyleRegistry();
  const props = cls => reg.token(cls, cls)[0].props;
  const REM = (p, field) => ((p.remM >>> BIT[field]) & 1) === 1 || ((p.remM2 >>> BIT2[field]) & 1) === 1;
  assert.deepEqual([props('h-13').h, props('h-13').hMode, REM(props('h-13'), 'h')], [52, 1, true]);
  assert.equal(props('w-15').w, 60);
  assert.deepEqual([props('gap-4.5').gapX, props('gap-4.5').gapY], [18, 18]);
  assert.equal(props('p-13').padL, 52);
  assert.equal(props('max-w-160').maxW, 640);
  assert.equal(props('min-w-7.5').minW, 30);
  assert.equal(props('top-13').insetT, 52);
  // scale keys keep their meaning (same record as before), and the theme wins over the formula
  assert.equal(props('p-4').padL, 16);
  assert.equal(props('p-px').padL, 1);
  const themed = new StyleRegistry(parseTheme('export default { spacing: { 13: 50 } };'));
  assert.deepEqual([themed.token('h-13', 'h-13')[0].props.h, REM(themed.token('h-13', 'h-13')[0].props, 'h')], [50, false]);
  // negative margins
  assert.deepEqual([props('-ml-1').marL, props('-mt-2').marT, props('-my-2').marB, props('-m-1').marR], [-4, -8, -8, -4]);
  assert.equal(props('-mx-px').marL, -1);
  assert.equal(props('-ml-4.5').marL, -18);
  // arbitrary radii
  assert.equal(props('rounded-[6px]').radius, 6);
  assert.equal(props('rounded-[0.5rem]').radius, 8);
  assert.equal(REM(props('rounded-[0.5rem]'), 'radius'), true);
  assert.equal(REM(props('rounded-[6px]'), 'radius'), false);
  // still errors: unit suffixes, negative padding, junk, negative calc, unitless arbitrary radius
  for (const bad of ['h-13px', '-p-2', '-px-2', 'w-1/13', 'rounded-[6]', 'rounded-[x]', 'rounded-[6%]', 'm-4.5.5', 'p-', '-m-[calc(1px+2%)]'])
    assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  // conflicts are by property, not by spelling
  assert.throws(() => reg.checkLiteral('h-13 h-14'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('m-4 -ml-1'));
  // Web: rem lengths, negative margins as calc(-1 * ...), px for arbitrary radius
  const ctx = createContext();
  tx('const v=<View class="h-13 gap-4.5 -ml-1 -mt-4.5 rounded-[6px] max-w-160"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{height:3\.25rem\}/);
  assert.match(css, /\{column-gap:1\.125rem\}/);
  assert.match(css, /\{row-gap:1\.125rem\}/);
  assert.match(css, /\{margin-left:calc\(-1 \* var\(--spacing-1, 0\.25rem\)\)\}/);
  assert.match(css, /\{margin-top:-1\.125rem\}/);
  assert.match(css, /\{border-radius:6px\}/);
  assert.match(css, /\{max-width:40rem\}/);
});

// text-left | center | right (and start / end, LTR) are a native record field (textAlign, mask4); text-justify stays
// Web-only and shares the textAlign conflict bit.
test('text-align: record field, conflicts, variants, Web CSS; only text-justify is Web-only on the native target', () => {
  const reg = new StyleRegistry();
  for (const [name, value] of [['left', 0], ['center', 1], ['right', 2], ['start', 0], ['end', 2]]) {
    const recs = reg.token('text-' + name, 'x');
    assert.equal(webOf(recs[0].props), undefined, name);
    assert.equal(recs[0].props.textAlign, value, name);
    assert.deepEqual(propertyBits(recs[0].props), ['textAlign']);
    assert.equal(recs[0].props.mask4, 1 << BIT4.textAlign);
  }
  const justify = reg.token('text-justify', 'x')[0].props;
  assert.deepEqual(webOf(justify), { 'text-align': 'justify' });
  assert.deepEqual(propertyBits(justify), ['textAlign']);
  // a colour and a size are still colour and size
  assert.equal(reg.token('text-sm', 'x')[0].props.mask4, 0);
  assert.equal(reg.token('text-blue-500', 'x')[0].props.mask4, 0);
  // conflicts: same property, same variants (justify included)
  assert.throws(() => reg.checkLiteral('text-left text-center'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('text-justify text-center'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('text-left md:text-center text-sm text-blue-500'));
  // later wins in a merge: justify after center drops the native value to left (0) and keeps the Web declaration, and back
  const merged = { ...reg.token('text-center', 'x')[0].props };
  mergeProps(merged, reg.token('text-justify', 'x')[0].props);
  assert.deepEqual([merged.textAlign, webOf(merged)], [0, { 'text-align': 'justify' }]);
  mergeProps(merged, reg.token('text-right', 'x')[0].props);
  assert.deepEqual([merged.textAlign, webOf(merged)], [2, undefined]);
  // the native table carries the field
  const fresh = new StyleRegistry(), centered = fresh.styleOf('text-center');
  assert.equal(tableRecords(fresh, centered).length, 1);
  assert.equal(tableRecords(fresh, centered)[0].props.textAlign, 1);
  // Web: one atom per (variant, property); variants and later-wins merge as for any class
  const ctx = createContext();
  tx('const v=<View class={["text-left md:text-center", on.value && "text-right"]}/>;', ctx);
  const { table: atomTable } = webAtoms(ctx);
  const atoms = token => atomTable[token].filter((_, i) => i % 2 === 1), keys = token => atomTable[token].filter((_, i) => i % 2 === 0);
  assert.equal(atomTable['text-left'].length, 2);
  assert.equal(keys('text-left')[0], keys('text-right')[0], 'the same conflict key: the later class replaces the earlier one');
  assert.notEqual(keys('text-left')[0], keys('md:text-center')[0]);
  const css = ctx.cssModule();
  assert.match(css, new RegExp('\\.' + atoms('text-left')[0] + '\\{text-align:left\\}'));
  assert.match(css, new RegExp('\\.' + atoms('text-right')[0] + '\\{text-align:right\\}'));
  assert.match(css, new RegExp('@media \\(min-width: 768px\\)\\{\\.' + atoms('md:text-center')[0] + '\\{text-align:center\\}'));
  // native: text-center is fine and in the run-time class table; text-justify names the class and the position
  const native = createContext();
  tx('const v=<View class="p-2"/>;\nconst w=<View class="flex text-center"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  const justified = classContext('flex text-justify');
  assert.throws(() => nativeModule(justified), e => /^app:c\.tsx:0:42: class 'text-justify' \(text-align\) is Web-only: the native text layout has no justification/.test(e.message));
  const dyn = createContext();
  tx('const v=<View class={name.value}/>;\nconst words = ["flex", "text-center", "text-justify"];', dyn);
  dyn.add([{ kind: 'use', feature: 'dynClass' }]);
  assert.match(nativeModule(dyn), /text-center/);
  assert.doesNotMatch(nativeModule(dyn), /text-justify/);
});

// Auto margins are Web-only classes that share the conflict bit of the numeric margin.
test('auto margins: native margin mode, conflicts with numeric margins, later wins, Web CSS, native class table', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  const AUTO = 9;
  assert.deepEqual([rec('ml-auto').marLMode, rec('ml-auto').marL, webOf(rec('ml-auto'))], [AUTO, 0, undefined]);
  assert.deepEqual([rec('mx-auto').marLMode, rec('mx-auto').marRMode, rec('mx-auto').marTMode], [AUTO, AUTO, 0]);
  assert.deepEqual(['marTMode', 'marRMode', 'marBMode', 'marLMode'].map(k => rec('m-auto')[k]), [AUTO, AUTO, AUTO, AUTO]);
  assert.deepEqual([rec('my-auto').marTMode, rec('my-auto').marBMode, rec('my-auto').marLMode], [AUTO, AUTO, 0]);
  assert.deepEqual(propertyBits(rec('mx-auto')), ['marR', 'marL']);
  for (const cls of ['ml-auto', 'mx-auto', 'my-auto', 'mt-auto', 'mr-auto', 'mb-auto', 'm-auto']) assert.equal(reg.isWebOnly(cls), false, cls);
  for (const bad of ['-ml-auto', 'p-auto', 'ml-auto-2', 'mx-auto/2']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  // same property = conflict; a side after the shorthand is a refinement (as m-4 ml-2)
  assert.throws(() => reg.checkLiteral('ml-2 ml-auto'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('mx-auto mx-4'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('m-4 ml-auto'));
  assert.doesNotThrow(() => reg.checkLiteral('mx-auto md:mx-4 hover:ml-2'));
  // merging records: the later class wins, auto or numeric
  const merged = literal => reg.resolve(literal)[0].props;
  assert.deepEqual([merged('m-4 ml-auto').marLMode, merged('m-4 ml-auto').marT], [AUTO, 16]);
  assert.deepEqual([merged('ml-auto ml-2').marLMode, merged('ml-auto ml-2').marL], [0, 8]);
  assert.deepEqual([merged('ml-2 mt-auto').marTMode, merged('ml-2 mt-auto').marL], [AUTO, 8]);
  // Web: margin-*: auto from the field; atoms keyed like the numeric margin so the later class replaces the earlier one
  const ctx = createContext();
  tx('const v=<View class={["ml-2 p-2", on.value && "ml-auto"]}/>;const w=<View class="mx-auto"/>;', ctx);
  const { table } = webAtoms(ctx);
  assert.equal(table['ml-auto'][0], table['ml-2'][0]);
  const css = ctx.cssModule();
  assert.match(css, /\{margin-left:auto\}/);
  assert.doesNotMatch(css, /margin-left:0px;margin-left:auto/);
  assert.match(css, /\{margin-right:auto\}/);
  // native target: no Web-only error; run-time class strings keep mx-auto in the native class table
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex ml-auto"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  const dyn = createContext();
  tx('const v=<View class={name.value}/>;\nconst words = ["flex", "mx-auto"];', dyn);
  dyn.add([{ kind: 'use', feature: 'dynClass' }]);
  assert.match(nativeModule(dyn), /mx-auto/);
});

// Single-side borders are record fields (borderT/R/B/L, mask3 23–26); a side that is set wins over the four-sided `border`.
test('single-side borders: record fields, conflicts, side wins over the four-sided border, Web CSS, native', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  const sides = cls => ['borderT', 'borderR', 'borderB', 'borderL'].map(k => propertyBits(rec(cls)).includes(k) ? rec(cls)[k] : null);
  assert.deepEqual(sides('border-b'), [null, null, 1, null]);
  assert.deepEqual(sides('border-t-0'), [0, null, null, null]);
  assert.deepEqual(sides('border-l-2'), [null, null, null, 2]);
  assert.deepEqual(sides('border-r-8'), [null, 8, null, null]);
  assert.deepEqual(sides('border-x'), [null, 1, null, 1]);
  assert.deepEqual(sides('border-y-4'), [4, null, 4, null]);
  for (const cls of ['border-b', 'border-t-0', 'border-x', 'border-y-4']) {
    assert.equal(webOf(rec(cls)), undefined, cls);
    assert.equal(reg.isWebOnly(cls), false, cls);
  }
  for (const bad of ['border-t-3', 'border-b-', 'border-b-2px', 'border-q', 'border-x-1']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  // colours and the four-sided border are unchanged
  assert.deepEqual(propertyBits(rec('border')), ['borderW']);
  assert.equal(webOf(rec('border-red-500')), undefined);
  // conflicts: the same side twice; the four-sided border and a side do not conflict (the side refines it)
  assert.throws(() => reg.checkLiteral('border-t border-t-2'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('border-l border-x'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('border-x border-l-0'), 'a later side refines the shorthand, as p-4 pl-2');
  assert.doesNotThrow(() => reg.checkLiteral('border border-t-0 border-b-2'));
  assert.doesNotThrow(() => reg.checkLiteral('border-t md:border-t-0 hover:border-b border-red-500'));
  // merging: a side keeps its value whatever the order (as the Web rules: the side rules follow the four-sided rule)
  const merged = literal => reg.resolve(literal)[0].props;
  assert.deepEqual([merged('border-t-0 border-2').borderW, merged('border-t-0 border-2').borderT, (merged('border-t-0 border-2').mask3 >>> 23) & 15], [2, 0, 1]);
  assert.deepEqual([merged('border-x border-l-4').borderL, merged('border-x border-l-4').borderR], [4, 1]);
  // Web: width + solid style per side, the side rules after the four-sided rule
  const ctx = createContext();
  tx('const v=<View class={["border border-t-0", "border-b-2"]}/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{border-top-width:0px;border-top-style:solid\}/);
  assert.match(css, /\{border-bottom-width:2px;border-bottom-style:solid\}/);
  assert.ok(css.indexOf('border-width:1px') < css.indexOf('border-top-width:0px'), 'the side rule follows the four-sided rule');
  assert.ok(css.indexOf('border-width:1px') < css.indexOf('border-bottom-width:2px'));
  // native target: no Web-only error; run-time class strings keep border-b-2 in the native class table
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex border-b"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  const dyn = createContext();
  tx('const v=<View class={name.value}/>;\nconst words = ["flex", "border-b-2"];', dyn);
  dyn.add([{ kind: 'use', feature: 'dynClass' }]);
  assert.match(nativeModule(dyn), /border-b-2/);
});

// whitespace-pre | pre-wrap | pre-line, break-* and wrap-* are record fields (whitespace 2–4, overflowWrap and wordBreak on
// mask4); whitespace-break-spaces stays Web-only and shares the whitespace conflict bit.
test('whitespace-pre* and break-*: record fields, conflicts, later-wins, Web CSS; only break-spaces is Web-only', () => {
  const reg = new StyleRegistry();
  const props = cls => reg.token(cls, cls)[0].props;
  for (const [name, value] of [['normal', 0], ['nowrap', 1], ['pre', 2], ['pre-wrap', 3], ['pre-line', 4]]) {
    assert.equal(props('whitespace-' + name).whitespace, value, name);
    assert.equal(webOf(props('whitespace-' + name)), undefined, name);
    assert.deepEqual(propertyBits(props('whitespace-' + name)), ['whitespace']);
  }
  assert.deepEqual(webOf(props('whitespace-break-spaces')), { 'white-space': 'break-spaces' });
  assert.deepEqual(propertyBits(props('whitespace-break-spaces')), ['whitespace']);
  const fields = cls => [props(cls).overflowWrap, props(cls).wordBreak, webOf(props(cls)), propertyBits(props(cls)).join()];
  assert.deepEqual(fields('break-words'), [1, 0, undefined, 'overflowWrap']);
  assert.deepEqual(fields('wrap-break-word'), [1, 0, undefined, 'overflowWrap']);
  assert.deepEqual(fields('wrap-anywhere'), [2, 0, undefined, 'overflowWrap']);
  assert.deepEqual(fields('wrap-normal'), [0, 0, undefined, 'overflowWrap']);
  assert.deepEqual(fields('break-all'), [0, 1, undefined, 'wordBreak']);
  assert.deepEqual(fields('break-keep'), [0, 2, undefined, 'wordBreak']);
  assert.deepEqual(fields('break-normal'), [0, 0, undefined, 'overflowWrap,wordBreak']);
  assert.equal(props('break-all').mask4, 1 << BIT4.wordBreak);
  assert.equal(props('truncate').whitespace, 1);
  for (const bad of ['whitespace-pre-x', 'break', 'break-x', 'wrap-x']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  // conflicts: the whole white-space family shares one bit; break-all and break-words are different properties
  assert.throws(() => reg.checkLiteral('whitespace-nowrap whitespace-pre'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('whitespace-pre whitespace-pre-wrap'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('whitespace-pre whitespace-break-spaces'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('break-words wrap-anywhere'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('break-all break-words whitespace-pre-wrap'));
  // later wins across sources: a later native value clears the earlier Web declaration, and back
  const merged = reg.resolve('whitespace-break-spaces whitespace-pre-line')[0].props;
  assert.deepEqual([merged.whitespace, webOf(merged)], [4, undefined]);
  assert.deepEqual(webOf(reg.resolve('whitespace-nowrap whitespace-break-spaces')[0].props), { 'white-space': 'break-spaces' });
  // Web: same atom key for the whole whitespace family, so the later class replaces the earlier one
  const ctx = createContext();
  tx('const v=<View class={["whitespace-nowrap break-all", on.value && "whitespace-pre-wrap", "wrap-anywhere whitespace-pre-line break-keep"]}/>;', ctx);
  const { table } = webAtoms(ctx);
  assert.equal(table['whitespace-nowrap'][0], table['whitespace-pre-wrap'][0]);
  const css = ctx.cssModule();
  assert.match(css, /\{white-space:pre-wrap\}/);
  assert.match(css, /\{white-space:pre-line\}/);
  assert.match(css, /\{word-break:break-all\}/);
  assert.match(css, /\{word-break:keep-all\}/);
  assert.match(css, /\{overflow-wrap:anywhere\}/);
  // native target: the families are fine; break-spaces is still a Web-only error with position
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex break-all whitespace-pre wrap-anywhere"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  const spaces = classContext('whitespace-break-spaces');
  assert.throws(() => nativeModule(spaces), /class 'whitespace-break-spaces' \(white-space\) is Web-only: the native text layout has no break-spaces/);
});

// Font families (theme fontFamily), arbitrary / extra weights, tabular-nums and tracking.
test('font-mono / theme fontFamily, font weights, tabular-nums, tracking', () => {
  // theme parsing
  const theme = parseTheme('export default { fontFamily: { mono: ["JetBrains Mono", "monospace"], brand: "Inter, sans-serif" } };');
  assert.equal(theme.fontFamily.get('mono'), '"JetBrains Mono", monospace');
  assert.equal(theme.fontFamily.get('brand'), 'Inter, sans-serif');
  for (const bad of ['fontFamily: { mono: 1 }', 'fontFamily: { mono: [] }', 'fontFamily: { mono: ["a;b"] }', 'fontFamily: { Mono: "x" }', 'fontFamily: []'])
    assert.throws(() => parseTheme(`export default { ${bad} };`), ThemeError, bad);
  const reg = new StyleRegistry(theme);
  const plain = new StyleRegistry();
  const web = (r, cls) => webOf(r.token(cls, cls)[0].props);
  assert.deepEqual(web(reg, 'font-mono'), { 'font-family': '"JetBrains Mono", monospace' });
  assert.deepEqual(web(reg, 'font-brand'), { 'font-family': 'Inter, sans-serif' });
  assert.match(web(plain, 'font-mono')['font-family'], /^ui-monospace, SFMono-Regular, Menlo/);
  assert.match(web(plain, 'font-sans')['font-family'], /^ui-sans-serif/);
  assert.match(web(plain, 'font-serif')['font-family'], /^ui-serif/);
  assert.throws(() => plain.token('font-brand', 'x'), UiStyleError, 'a theme name is only known with that theme');
  assert.throws(() => plain.token('font-nope', 'x'), UiStyleError);
  // weights are native fields
  const weight = cls => plain.token(cls, cls)[0].props;
  for (const [name, n] of Object.entries({ thin: 100, extralight: 200, light: 300, normal: 400, medium: 500, semibold: 600, bold: 700, extrabold: 800, black: 900 }))
    assert.equal(weight('font-' + name).weight, n, name);
  assert.equal(weight('font-[550]').weight, 550);
  assert.deepEqual(propertyBits(weight('font-[550]')), ['weight']);
  for (const bad of ['font-[0]', 'font-[1001]', 'font-[bold]', 'font-[]']) assert.throws(() => plain.token(bad, bad), UiStyleError, bad);
  // other Web-only classes
  // tabular-nums / normal-nums are native fields (see the font-variant-numeric test below)
  assert.equal(web(plain, 'tabular-nums'), undefined);
  // tracking is a native field (see the tracking test below)
  assert.equal(web(plain, 'tracking-tight'), undefined);
  // conflicts: family vs family, weight vs weight; family and weight are different properties
  assert.throws(() => plain.checkLiteral('font-mono font-sans'), UiClassConflictError);
  assert.throws(() => plain.checkLiteral('font-bold font-[550]'), UiClassConflictError);
  assert.throws(() => plain.checkLiteral('tracking-tight tracking-wide'), UiClassConflictError);
  assert.doesNotThrow(() => plain.checkLiteral('font-mono font-bold tabular-nums tracking-tight text-sm'));
  // Web CSS (the value comes from the theme)
  const ctx = createContext(theme);
  tx('const v=<View class="font-mono font-[550] tabular-nums tracking-tight"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{font-family:"JetBrains Mono", monospace\}/);
  assert.match(css, /\{font-weight:550\}/);
  assert.match(css, /\{font-variant-numeric:tabular-nums\}/);
  assert.match(css, /\{letter-spacing:-0\.025em\}/);
  // native target: the weights are fine; font-mono / font-sans are native, serif stays a Web-only error with the position
  const ok = createContext();
  tx('const v=<View class="font-[550]"/>;const b=<View class="font-black"/>;', ok);
  assert.doesNotThrow(() => nativeModule(ok));
  const native = classContext('flex font-serif');
  assert.throws(() => nativeModule(native), e => /^app:c\.tsx:0:42: class 'font-serif' \(font-family\) is Web-only: the native renderer has no serif font/.test(e.message));
});

// font-sans / font-mono / theme families are the record field fontFamily (0 sans, 1 mono; inherited; conflict bit on mask4)
// plus the Web font stack; the bundled lith-mono outlines are registered (registerFont) only by programs that use mono.
test('font-family: record field from the stack generic, serif Web-only, Web CSS, lith-mono linked on demand', () => {
  assert.equal(BIT4.fontFamily, 7);
  assert.deepEqual([fontFamilyField('ui-monospace, Menlo, monospace'), fontFamilyField('"JetBrains Mono", monospace'), fontFamilyField('Inter, sans-serif'),
    fontFamilyField('system-ui'), fontFamilyField('"Fira Code"'), fontFamilyField('Georgia, serif'), fontFamilyField("'Iowan', ui-serif, sans-serif")],
  [1, 1, 0, 0, 0, undefined, undefined]);
  const themeText = 'export default { fontFamily: { code: ["JetBrains Mono", "monospace"], brand: "Inter, sans-serif", book: "Georgia, serif", sans: "ui-monospace, monospace" } };';
  const theme = parseTheme(themeText);
  const reg = new StyleRegistry(theme);
  const plain = new StyleRegistry();
  const props = (r, cls) => r.token(cls, cls)[0].props;
  for (const [r, cls, v] of [[plain, 'font-sans', 0], [plain, 'font-mono', 1], [reg, 'font-code', 1], [reg, 'font-brand', 0], [reg, 'font-sans', 1]]) {
    const p = props(r, cls);
    assert.deepEqual([p.fontFamily, p.mask4, propertyBits(p)], [v, 1 << BIT4.fontFamily, ['fontFamily']], cls);
    assert.ok(typeof webOf(p)['font-family'] === 'string', cls);
    assert.equal(r.isWebOnly(cls), false, cls);
    assert.deepEqual(r.webOnly(cls), [], cls);
  }
  // serif: Web-only, but it still owns the fontFamily conflict bit (native would fall back to sans)
  for (const [r, cls] of [[plain, 'font-serif'], [reg, 'font-book']]) {
    assert.deepEqual(propertyBits(props(r, cls)), ['fontFamily'], cls);
    assert.equal(r.isWebOnly(cls), true, cls);
    assert.match(r.webOnly(cls)[0].reason, /no serif font/);
  }
  assert.throws(() => plain.checkLiteral('font-mono font-serif'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('font-code font-brand'), UiClassConflictError);
  assert.doesNotThrow(() => plain.checkLiteral('font-mono font-bold italic underline tabular-nums tracking-wide'));
  // merge: the later family wins on both targets (the Web stack goes with the field)
  const merge = (r, a, b) => { const d = { ...props(r, a) }; mergeProps(d, props(r, b)); return d; };
  const m = merge(plain, 'font-serif', 'font-mono');
  assert.deepEqual([m.fontFamily, webOf(m)['font-family']], [1, webOf(props(plain, 'font-mono'))['font-family']]);
  assert.equal(merge(plain, 'font-mono', 'italic').fontFamily, 1);
  // Web CSS: the theme stack, once (the field itself is not output)
  const web = createContext(theme);
  tx('const v=<View class={["font-code", on.value && "font-brand", "hover:font-sans"]}/>;', web);
  const css = web.cssModule();
  assert.match(css, /\{font-family:"JetBrains Mono", monospace\}/);
  assert.match(css, /\{font-family:Inter, sans-serif\}/);
  assert.match(css, /:where\(:hover\)\{font-family:ui-monospace, monospace\}/);
  assert.doesNotMatch(css, /fontFamily|font-family:[01]\b/);
  // native: no diagnostic; registerFont(lith-mono) only when a mono record exists
  const sansOnly = createContext();
  tx('const v=<View class="flex font-sans"/>;', sansOnly);
  assert.doesNotMatch(nativeModule(sansOnly), /registerFont\(/);
  const none = createContext();
  tx('const v=<View class="flex"/>;', none);
  assert.doesNotMatch(nativeModule(none), /registerFont\(/);
  const mono = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<Text class="font-mono">x</Text>;', mono);
  const mod = nativeModule(mono);
  const calls = mod.match(/^registerFont\("([A-Za-z0-9+/=]+)"\);/gm) ?? [];
  assert.equal(calls.length, 1);
  assert.ok(calls[0].length > 15000, 'the lith-mono outlines are inlined');
  // a theme family that maps to mono links it too; a dynamic class string that can name font-mono counts (it is in the class table)
  const themed = createContext(theme);
  tx('const w=<Text class="font-code">x</Text>;', themed);
  assert.match(nativeModule(themed, { theme: themeText }), /registerFont\("/);
  const dyn = createContext();
  tx('const w=<Text class={on.value ? "font-mono" : "font-sans"}>x</Text>;', dyn);
  assert.match(nativeModule(dyn), /registerFont\("/);
});

// tracking-* is the record field letterSpacing (em, inherited; conflict bit on mask4), the same on Web, Node and native.
test('tracking-*: record field letterSpacing, conflicts, later-wins, Web CSS, no native diagnostic', () => {
  const reg = new StyleRegistry();
  const props = cls => reg.token(cls, cls)[0].props;
  for (const [name, em] of Object.entries({ tighter: -0.05, tight: -0.025, normal: 0, wide: 0.025, wider: 0.05, widest: 0.1 })) {
    assert.equal(props('tracking-' + name).letterSpacing, em, name);
    assert.equal(webOf(props('tracking-' + name)), undefined, name);
    assert.deepEqual(propertyBits(props('tracking-' + name)), ['letterSpacing'], name);
    assert.equal(props('tracking-' + name).mask4, 1 << BIT4.letterSpacing, name);
  }
  assert.equal(BIT4.letterSpacing, 3);
  assert.ok(FIELDS.includes('letterSpacing'));
  for (const bad of ['tracking', 'tracking-x', 'tracking-[1px]']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  assert.throws(() => reg.checkLiteral('tracking-tight tracking-wide'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('tracking-wide text-center break-all'));
  // later wins in merges; a merge without tracking keeps it
  const merge = (a, b) => { const d = { ...props(a) }; mergeProps(d, props(b)); return d; };
  assert.equal(merge('tracking-tight', 'tracking-widest').letterSpacing, 0.1);
  assert.equal(merge('tracking-wider', 'text-center').letterSpacing, 0.05);
  // Web CSS
  const ctx = createContext();
  tx('const v=<View class={["tracking-tighter", on.value && "tracking-widest", "tracking-normal"]}/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{letter-spacing:-0\.05em\}/);
  assert.match(css, /\{letter-spacing:0\.1em\}/);
  assert.match(css, /\{letter-spacing:0em\}/);
  // native target: no Web-only diagnostic any more
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex tracking-wide"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
});

// tabular-nums etc. are the record field fontVariantNumeric (one property, later wins; inherited; conflict bit on mask4).
test('font-variant-numeric: record field, conflicts, later-wins, Web CSS, no native diagnostic', () => {
  const reg = new StyleRegistry();
  const props = cls => reg.token(cls, cls)[0].props;
  for (const [cls, v] of [['normal-nums', 0], ['tabular-nums', 1], ['proportional-nums', 2], ['lining-nums', 3], ['oldstyle-nums', 4], ['slashed-zero', 5]]) {
    assert.deepEqual([props(cls).fontVariantNumeric, webOf(props(cls)), propertyBits(props(cls))], [v, undefined, ['fontVariantNumeric']], cls);
    assert.equal(props(cls).mask4, 1 << BIT4.fontVariantNumeric, cls);
  }
  assert.equal(BIT4.fontVariantNumeric, 6);
  assert.throws(() => reg.checkLiteral('tabular-nums slashed-zero'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('tabular-nums italic underline tracking-wide'));
  const merge = (a, b) => { const d = { ...props(a) }; mergeProps(d, props(b)); return d; };
  assert.equal(merge('tabular-nums', 'normal-nums').fontVariantNumeric, 0);
  assert.equal(merge('oldstyle-nums', 'italic').fontVariantNumeric, 4);
  assert.deepEqual([props('cells-1').fontVariantNumeric, props('cells-2').fontVariantNumeric], [6, 7], 'the grid of a terminal');
  const ctx = createContext();
  tx('const v=<View class={["tabular-nums", on.value && "slashed-zero", "hover:oldstyle-nums"]}/>;', ctx);
  const css = ctx.cssModule();
  for (const rule of ['font-variant-numeric:tabular-nums', 'font-variant-numeric:slashed-zero']) assert.ok(css.includes('{' + rule + '}'), rule);
  assert.match(css, /:where\(:hover\)\{font-variant-numeric:oldstyle-nums\}/);
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex tabular-nums hover:normal-nums"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
});

// Line-clamp-* is the record field lineClamp (lines, 0 = none) plus overflow hidden; Web gets the -webkit-box recipe.
test('line-clamp-*: record field lineClamp, overflow, conflicts, Web CSS, style prop', () => {
  const reg = new StyleRegistry();
  const props = cls => reg.token(cls, cls)[0].props;
  for (let n = 1; n <= 6; n++) {
    const p = props('line-clamp-' + n);
    assert.deepEqual([p.lineClamp, p.overflowX, p.overflowY, webOf(p)], [n, 2, 2, undefined], 'line-clamp-' + n);
    assert.equal(p.mask4 & (1 << BIT4.lineClamp), 1 << BIT4.lineClamp);
  }
  assert.equal(BIT4.lineClamp, 8);
  assert.deepEqual([props('line-clamp-[12]').lineClamp, props('line-clamp-none').lineClamp, props('line-clamp-none').overflowY], [12, 0, 0]);
  for (const bad of ['line-clamp-0', 'line-clamp-256', 'line-clamp-[0]', 'line-clamp-x', 'line-clamp-']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  assert.throws(() => reg.checkLiteral('line-clamp-2 line-clamp-3'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('line-clamp-2 text-sm leading-6 break-words'));
  const merge = (a, b) => { const d = { ...props(a) }; mergeProps(d, props(b)); return d; };
  assert.deepEqual([merge('line-clamp-2', 'line-clamp-none').lineClamp, merge('line-clamp-none', 'line-clamp-3').lineClamp], [0, 3]);
  const ctx = createContext();
  tx('const v=<Text class={["line-clamp-2", on.value && "line-clamp-none", "md:line-clamp-4"]}/>;', ctx);
  const css = ctx.cssModule();
  assert.ok(css.includes('{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}'));
  assert.ok(css.includes('{display:block;-webkit-box-orient:horizontal;-webkit-line-clamp:unset}'));
  for (const rule of ['overflow-x:hidden', 'overflow-y:hidden', 'overflow-x:visible', 'overflow-y:visible']) assert.ok(css.includes(rule), rule);
  assert.match(css, /-webkit-line-clamp:4/);
  const native = createContext();
  tx('const v=<Text class="line-clamp-2"/>;\nconst w=<Text class="line-clamp-none md:line-clamp-3" style={{ lineClamp: 2 }}/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
});

// Interaction hints (resize, touch-action) are Web-only (pointer-events, visibility, cursor and
// select-*: native fields).
test('select / resize / overscroll: records, conflicts, variants, Web CSS, native error', () => {
  const reg = new StyleRegistry();
  const web = cls => webOf(reg.token(cls, cls)[0].props);
  assert.equal(web('cursor-pointer'), undefined);
  assert.equal(web('select-text'), undefined);
  assert.equal(web('select-none'), undefined);
  assert.equal(web('pointer-events-none'), undefined);
  assert.deepEqual(web('resize-none'), { resize: 'none' });
  assert.deepEqual(web('resize'), { resize: 'both' });
  assert.deepEqual(web('resize-y'), { resize: 'vertical' });
  assert.equal(web('overscroll-contain'), undefined);
  assert.equal(web('invisible'), undefined);
  assert.equal(web('visible'), undefined);
  assert.deepEqual(web('touch-pan-y'), { 'touch-action': 'pan-y' });
  for (const bad of ['cursor-foo', 'cursor-', 'select-foo', 'pointer-events-all', 'resize-z', 'overscroll-contain-x', 'touch-foo']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  // existing look-alikes stay what they were
  assert.equal(web('overflow-visible'), undefined);
  assert.equal(web('hidden'), undefined);
  // conflicts and variants
  assert.throws(() => reg.checkLiteral('cursor-pointer cursor-default'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('visible invisible'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('cursor-pointer hover:cursor-default disabled:cursor-not-allowed select-none disabled:pointer-events-none'));
  // Web CSS, with the disabled variant
  const ctx = createContext();
  tx('const v=<View class="cursor-pointer select-text disabled:pointer-events-none resize-none invisible overscroll-contain"/>;', ctx);
  const css = ctx.cssModule();
  for (const rule of ['cursor:pointer', 'user-select:text', 'resize:none', 'visibility:hidden', 'overscroll-behavior-x:contain', 'overscroll-behavior-y:contain']) assert.match(css, new RegExp('\\{' + rule + '\\}'), rule);
  assert.match(css, /:where\(:is\(:disabled,\[disabled\]\)\)\{pointer-events:none\}/);
  // native target: every one of them is a clear error; pointer-events says why
  for (const [cls, property, why] of [['resize-none', 'resize', 'no resize handles']]) {
    const native = classContext(`flex ${cls}`);
    assert.throws(() => nativeModule(native), e => e.message.startsWith('app:c.tsx:0:42:') && e.message.includes(`class '${cls}' (${property}) is Web-only`) && e.message.includes(why), cls);
  }
});

// E1: select-* (field userSelect, mask3 bit 28: 0 auto 1 none 2 text 3 all) and caret-<colour> (field caretColor,
// mask3 bit 29) are native record fields, inherited like CSS; Web CSS from the fields; no native diagnostic.
test('select-* / caret-*: native fields, conflicts, variants, Web CSS, native collection succeeds', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  for (const [k, name] of ['auto', 'none', 'text', 'all'].entries()) {
    const p = rec('select-' + name);
    assert.equal(p.userSelect, k, name);
    assert.equal(webOf(p), undefined, name);
    assert.deepEqual(propertyBits(p), ['userSelect'], name);
    assert.equal(reg.isWebOnly('select-' + name), false, name);
  }
  const caret = rec('caret-red-500');
  assert.equal(caret.caretColor >>> 0, rec('text-red-500').color >>> 0);
  assert.deepEqual(propertyBits(caret), ['caretColor']);
  assert.equal(rec('caret-[#123456]').caretColor >>> 0, 0x123456ff);
  for (const bad of ['select-foo', 'caret-nope', 'caret-']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  assert.throws(() => reg.checkLiteral('select-none select-text'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('caret-red-500 caret-blue-500'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('select-none hover:select-text caret-red-500 dark:caret-white'));
  const ctx = createContext();
  tx('const v=<View class="select-none caret-red-500 disabled:select-text"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /user-select:none/);
  assert.match(css, /caret-color:/);
  assert.match(css, /:where\(:is\(:disabled,\[disabled\]\)\)\{user-select:text\}/);
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex select-none caret-red-500"/>;\nconst u=<View class={["p-1", on.value && "select-all"]}/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  assert.equal(native.reg.webOnly('flex select-none select-text caret-red-500').length, 0);
});

// fill-* / stroke-* / stroke-N are the <Path> paint fields fill / stroke (0 none, 1 currentColor, else 0xRRGGBBAA) and
// strokeWidth (mask4 bits 18–20), inherited like SVG; Web CSS fill / stroke / stroke-width; fill-mode-* stays the animation fill mode.
test('fill-* / stroke-*: native paint fields, widths, conflicts, Web CSS', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  assert.equal(rec('fill-red-500').fill >>> 0, rec('text-red-500').color >>> 0);
  assert.equal(rec('stroke-red-500').stroke >>> 0, rec('text-red-500').color >>> 0);
  assert.equal(rec('fill-none').fill, 0);
  assert.equal(rec('fill-current').fill, 1);
  assert.equal(rec('stroke-current').stroke, 1);
  assert.equal(rec('stroke-none').stroke, 0);
  assert.equal(rec('stroke-2').strokeWidth, 2);
  assert.equal(rec('stroke-[1.5]').strokeWidth, 1.5);
  assert.equal(rec('stroke-[3px]').strokeWidth, 3);
  assert.equal(rec('fill-[#123456]').fill >>> 0, 0x123456ff);
  assert.deepEqual(propertyBits(rec('fill-red-500')), ['fill']);
  assert.deepEqual(propertyBits(rec('stroke-1')), ['strokeWidth']);
  for (const [cls, bit] of [['fill-none', 18], ['stroke-none', 19], ['stroke-0', 20]]) assert.equal(BIT4[propertyBits(rec(cls))[0]], bit, cls);
  // fill-mode-* is the animation fill mode, not a paint
  assert.ok(!propertyBits(rec('fill-mode-forwards')).includes('fill'));
  for (const bad of ['fill-nope', 'stroke-nope', 'fill-']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  assert.throws(() => reg.checkLiteral('fill-red-500 fill-blue-500'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('fill-red-500 stroke-blue-500 stroke-2 hover:fill-blue-500 dark:stroke-white'));
  const ctx = createContext();
  tx('const v=<View class="fill-none stroke-red-500 stroke-2 hover:fill-current"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /fill:none/);
  assert.match(css, /stroke:var\(--color-red-500, #ef4444ff\)/);
  assert.match(css, /stroke-width:2/);
  assert.match(css, /:where\(:hover\)\{fill:currentColor\}/);
  const native = createContext();
  tx('const v=<View class="flex fill-none stroke-red-500 stroke-2 transition-colors"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
});

// cursor-* is a native record field (mask3 bit 27, inherited like CSS; the value is the CURSOR index); Web CSS from the
// field; no native diagnostic; the host's keyword table (UiApp.cursor) has the same order.
test('cursor-*: native field, every keyword, conflicts, variants, Web CSS, native collection succeeds', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  assert.equal(CURSOR.length, 23);
  assert.equal(CURSOR[0], 'auto');
  for (const [k, name] of CURSOR.entries()) {
    const p = rec('cursor-' + name);
    assert.equal(p.cursor, k, name);
    assert.equal(webOf(p), undefined, name);
    assert.deepEqual(propertyBits(p), ['cursor'], name);
    assert.equal(reg.isWebOnly('cursor-' + name), false, name);
  }
  for (const bad of ['cursor-foo', 'cursor-', 'cursor-hand', 'cursor-[pointer]']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  assert.throws(() => reg.checkLiteral('cursor-pointer cursor-default'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('cursor-pointer hover:cursor-default disabled:cursor-not-allowed pointer-events-none'));
  // later wins across literals
  assert.equal(reg.resolve('cursor-pointer')[0].props.cursor, 2);
  // Web CSS from the field, with variants
  const ctx = createContext();
  tx('const v=<View class="cursor-pointer disabled:cursor-not-allowed"/>;const w=<View class="cursor-zoom-in hover:cursor-grabbing"/>;', ctx);
  const css = ctx.cssModule();
  for (const rule of ['cursor:pointer', 'cursor:zoom-in']) assert.match(css, new RegExp('\\{' + rule + '\\}'), rule);
  assert.match(css, /:where\(:is\(:disabled,\[disabled\]\)\)\{cursor:not-allowed\}/);
  assert.match(css, /:where\(:hover\)\{cursor:grabbing\}/);
  // native: no Web-only diagnostic, and dynamic classes are in the run-time class table
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex cursor-pointer hover:cursor-default"/>;\nconst u=<View class={["p-1", on.value && "cursor-text"]}/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  assert.equal(native.reg.webOnly('flex cursor-pointer cursor-text cursor-none').length, 0);
  assert.match(nativeModule(native), /registerClasses\("[^"]*\bcursor-text\b/);
  // the host reads its keyword table from the generated style table (one source: style-fields.json `cursors`), in this order
  const table = readFileSync(new URL('../../lapis/src/generated/style-table.ts', import.meta.url), 'utf8');
  const values = /"cursor":\{[^}]*"values":(\[[^\]]*\])/.exec(table);
  assert.ok(values, 'cursor in the generated style table');
  assert.deepEqual(JSON.parse(values[1]), CURSOR);
  const app = readFileSync(new URL('../../lapis/src/host/native/app.ts', import.meta.url), 'utf8');
  assert.match(app, /const CURSOR_NAMES = styleTable\.cursor\.values;/, 'the host keeps no copy of the list');
});

// pointer-events-none / auto is a native record field (mask3 bit, inherited like CSS); Web CSS from the field; no native diagnostic.
test('pointer-events-none / auto: native field, conflicts, Web CSS, native collection succeeds', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  assert.deepEqual([rec('pointer-events-none').pointerEvents, rec('pointer-events-auto').pointerEvents], [1, 0]);
  for (const cls of ['pointer-events-none', 'pointer-events-auto']) {
    assert.equal(webOf(rec(cls)), undefined, cls);
    assert.deepEqual(propertyBits(rec(cls)), ['pointerEvents'], cls);
    assert.equal(reg.isWebOnly(cls), false, cls);
  }
  assert.throws(() => reg.token('pointer-events-all', 'pointer-events-all'), UiStyleError);
  assert.throws(() => reg.checkLiteral('pointer-events-none pointer-events-auto'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('pointer-events-none hover:pointer-events-auto disabled:pointer-events-none'));
  // later wins across literals; the native table carries the field
  assert.equal(reg.resolve('pointer-events-none')[0].props.pointerEvents, 1);
  assert.equal(tableRecords(reg, reg.styleOf('pointer-events-none'))[0].props.pointerEvents, 1);
  // Web CSS from the field
  const ctx = createContext();
  tx('const v=<View class="pointer-events-none"/>;const w=<View class="pointer-events-auto disabled:pointer-events-none"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{pointer-events:none\}/);
  assert.match(css, /\{pointer-events:auto\}/);
  assert.match(css, /:where\(:is\(:disabled,\[disabled\]\)\)\{pointer-events:none\}/);
  // native: no Web-only diagnostic, and the class is in the run-time class table
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex pointer-events-none"/>;\nconst u=<View class={["p-1", on.value && "pointer-events-auto"]}/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  assert.equal(native.reg.webOnly('flex pointer-events-none pointer-events-auto').length, 0);
});

// visible / invisible is a native record field (mask3 bit, inherited like CSS); Web CSS from the field; no native diagnostic.
test('visible / invisible: native field, conflicts, Web CSS, native collection succeeds', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  assert.deepEqual([rec('invisible').visibility, rec('visible').visibility], [1, 0]);
  for (const cls of ['visible', 'invisible']) {
    assert.equal(webOf(rec(cls)), undefined, cls);
    assert.deepEqual(propertyBits(rec(cls)), ['visibility'], cls);
    assert.equal(reg.isWebOnly(cls), false, cls);
  }
  for (const bad of ['invisible-x', 'visible-1', 'collapse']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  assert.throws(() => reg.checkLiteral('visible invisible'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('invisible group-hover:visible md:visible pointer-events-none'));
  assert.equal(tableRecords(reg, reg.styleOf('invisible'))[0].props.visibility, 1);
  const ctx = createContext();
  tx('const v=<View class="invisible"/>;const w=<View class="visible hover:invisible"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{visibility:hidden\}/);
  assert.match(css, /\{visibility:visible\}/);
  assert.match(css, /:where\(:hover\)\{visibility:hidden\}/);
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex invisible"/>;\nconst u=<View class={["p-1", on.value && "visible"]}/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  assert.equal(native.reg.webOnly('flex invisible visible').length, 0);
});

// Small typography / layout classes: Web-only ones share the native conflict bit where one exists.
test('inline-* / sr-only (Web-only) and min-h-auto / grow-N (native)', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  // underline / italic are native fields (see the decoration test below)
  for (const cls of ['underline', 'no-underline', 'line-through', 'italic', 'not-italic']) assert.equal(webOf(rec(cls)), undefined, cls);
  // items-baseline / self-baseline are native align values (see the baseline test below)
  assert.deepEqual([webOf(rec('inline-flex')), propertyBits(rec('inline-flex'))], [{ display: 'inline-flex' }, ['display']]);
  assert.deepEqual(webOf(rec('inline-block')), { display: 'inline-block' });
  // fixed is a native position (see the fixed test below)
  assert.match(webOf(rec('sr-only'))['@sr-only'], /^position:absolute;width:1px;height:1px;/);
  assert.match(webOf(rec('not-sr-only'))['@sr-only'], /^position:static;/);
  for (const bad of ['items-bottom', 'inline-grid', 'underline-2', 'italic-x', 'sr-only-x']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  // native fields
  assert.deepEqual([rec('min-h-auto').minHMode, rec('min-w-auto').minWMode, propertyBits(rec('min-h-auto'))], [0, 0, ['minH']]);
  assert.deepEqual([rec('grow-2').grow, rec('shrink-[2]').shrink, rec('grow-[0.5]').grow, rec('shrink-3').shrink], [2, 2, 0.5, 3]);
  assert.equal(webOf(rec('grow-2')), undefined);
  // conflicts: shared bits with the native classes, separate properties otherwise
  assert.throws(() => reg.checkLiteral('flex inline-flex'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('items-center items-baseline'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('sr-only not-sr-only'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('underline line-through'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('underline italic items-baseline hover:underline md:inline-flex'));
  // later wins across sources (the later native class clears the Web declaration)
  assert.equal(webOf(reg.resolve('inline-flex flex')[0].props), undefined);
  // Web CSS
  const ctx = createContext();
  tx('const v=<View class="underline italic inline-flex sr-only hover:underline"/>;', ctx);
  const css = ctx.cssModule();
  for (const rule of ['text-decoration-line:underline', 'font-style:italic', 'display:block;display:inline-flex',
    'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border-width:0']) assert.ok(css.includes('{' + rule + '}'), rule);
  assert.match(css, /:where\(:hover\)\{text-decoration-line:underline\}/);
  // native: Web-only error with position and reason; the native-field classes are fine
  for (const [cls, property, why] of [
    ['inline-flex', 'display', 'no inline formatting'], ['sr-only', '@sr-only', 'accessibility props']]) {
    const native = classContext(`${cls}`);
    assert.throws(() => nativeModule(native), e => e.message.startsWith('app:c.tsx:0:42:') && e.message.includes(`class '${cls}' (${property}) is Web-only`) && e.message.includes(why), cls);
  }
  const fine = createContext();
  tx('const v=<View class="min-h-auto grow-2 shrink-[2] underline italic"/>;', fine);
  assert.doesNotThrow(() => nativeModule(fine));
});

// items-baseline / self-baseline are native align values (align 4, self 5 = baseline + 1), the same on Web, Node and native.
test('items-baseline / self-baseline: native align values, conflicts, later wins, Web CSS, no native diagnostic', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  assert.deepEqual([rec('items-baseline').align, webOf(rec('items-baseline')), propertyBits(rec('items-baseline'))], [4, undefined, ['align']]);
  assert.deepEqual([rec('self-baseline').self, webOf(rec('self-baseline')), propertyBits(rec('self-baseline'))], [5, undefined, ['self']]);
  for (const cls of ['items-baseline', 'self-baseline', 'md:items-baseline']) assert.equal(reg.isWebOnly(cls), false, cls);
  assert.throws(() => reg.checkLiteral('items-center items-baseline'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('self-baseline self-end'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('items-baseline self-center md:items-center'));
  assert.equal(reg.resolve('items-center items-baseline')[0].props.align, 4);
  assert.equal(reg.resolve('items-baseline items-end')[0].props.align, 3);
  // Web: one declaration from the field (no stretch + baseline pair)
  const ctx = createContext();
  tx('const v=<View class="flex items-baseline"/>;const w=<View class="self-baseline"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{align-items:baseline\}/);
  assert.match(css, /\{align-self:baseline\}/);
  assert.doesNotMatch(css, /align-items:stretch;align-items:baseline/);
  // native: no Web-only error; run-time class strings keep them in the native class table
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex items-baseline"/>;\nconst u=<View class="self-baseline"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  const dyn = createContext();
  tx('const v=<View class={name.value}/>;\nconst words = ["flex", "items-baseline"];', dyn);
  dyn.add([{ kind: 'use', feature: 'dynClass' }]);
  assert.match(nativeModule(dyn), /items-baseline/);
});

// fixed is a native position (4): positioned against the window, outside ancestor scrolling and clipping.
test('fixed: native position 4, conflicts, later wins, Web CSS, no native diagnostic', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  assert.deepEqual([rec('fixed').position, webOf(rec('fixed')), propertyBits(rec('fixed'))], [4, undefined, ['position']]);
  assert.equal(reg.isWebOnly('fixed'), false);
  assert.equal(reg.isWebOnly('md:fixed'), false);
  assert.throws(() => reg.checkLiteral('relative fixed'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('fixed inset-0 md:absolute'));
  assert.equal(reg.resolve('absolute fixed')[0].props.position, 4);
  assert.equal(reg.resolve('fixed relative')[0].props.position, 1);
  // Web: one declaration from the field (no static + fixed pair)
  const ctx = createContext();
  tx('const v=<View class="fixed inset-0"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{position:fixed\}/);
  assert.doesNotMatch(css, /position:static;position:fixed/);
  // native: no Web-only error; run-time class strings keep fixed in the native class table
  const native = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="fixed top-0 right-0"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  const dyn = createContext();
  tx('const v=<View class={name.value}/>;\nconst words = ["flex", "fixed"];', dyn);
  dyn.add([{ kind: 'use', feature: 'dynClass' }]);
  assert.match(nativeModule(dyn), /registerClasses\("[^"]*\bfixed\b/);
});

// underline / line-through / overline / no-underline (textDecoration) and italic / not-italic (fontStyle) are record fields
// on mask4, the same on Web, Node and native.
test('underline / italic: record fields, conflicts, later-wins, Web CSS, no native diagnostic', () => {
  const reg = new StyleRegistry();
  const props = cls => reg.token(cls, cls)[0].props;
  for (const [cls, v] of [['no-underline', 0], ['underline', 1], ['line-through', 2], ['overline', 3]]) {
    assert.deepEqual([props(cls).textDecoration, webOf(props(cls)), propertyBits(props(cls))], [v, undefined, ['textDecoration']], cls);
    assert.equal(props(cls).mask4, 1 << BIT4.textDecoration, cls);
  }
  for (const [cls, v] of [['not-italic', 0], ['italic', 1]]) {
    assert.deepEqual([props(cls).fontStyle, webOf(props(cls)), propertyBits(props(cls))], [v, undefined, ['fontStyle']], cls);
    assert.equal(props(cls).mask4, 1 << BIT4.fontStyle, cls);
  }
  assert.deepEqual([BIT4.fontStyle, BIT4.textDecoration], [4, 5]);
  assert.throws(() => reg.checkLiteral('underline overline'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('italic not-italic'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('underline italic tracking-wide text-center'));
  const merge = (a, b) => { const d = { ...props(a) }; mergeProps(d, props(b)); return d; };
  assert.equal(merge('underline', 'no-underline').textDecoration, 0);
  assert.deepEqual([merge('italic', 'underline').fontStyle, merge('italic', 'underline').textDecoration], [1, 1]);
  const ctx = createContext();
  tx('const v=<View class={["underline not-italic", on.value && "line-through italic", "overline hover:no-underline"]}/>;', ctx);
  const css = ctx.cssModule();
  for (const rule of ['text-decoration-line:underline', 'text-decoration-line:line-through', 'text-decoration-line:overline', 'font-style:italic', 'font-style:normal'])
    assert.ok(css.includes('{' + rule + '}'), rule);
  assert.match(css, /:where\(:hover\)\{text-decoration-line:none\}/);
  // native target: no Web-only diagnostic any more
  const fine = createContext();
  tx('const v=<View class="flex"/>;\nconst w=<View class="flex underline italic hover:no-underline"/>;', fine);
  assert.doesNotThrow(() => nativeModule(fine));
});

// The four built-in animations have Web CSS; native-only classes fail with their position in the collection stage.
test('animate-spin / pulse / ping / bounce have Web CSS and keyframes (only the used ones); theme animations are a positioned native-only error', () => {
  const frames = { spin: '@keyframes lapis-spin{to{rotate:360deg}}', pulse: '@keyframes lapis-pulse{50%{opacity:.5}}', ping: '@keyframes lapis-ping{75%,100%{scale:2;opacity:0}}' };
  const ctx = createContext();
  tx('const v=<View class="animate-spin"/>;const w=<View class="motion-reduce:animate-none animate-pulse"/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{animation:lapis-spin 1s linear infinite\}/);
  assert.match(css, /\{animation:lapis-pulse 2s cubic-bezier\(0\.4,0,0\.6,1\) infinite\}/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\{\.l[0-9a-z]+\{animation:none\}\}/);
  assert.ok(css.includes(frames.spin) && css.includes(frames.pulse));
  assert.ok(!css.includes('@keyframes lapis-ping') && !css.includes('@keyframes lapis-bounce'), 'only the keyframes that are used');
  const more = createContext();
  tx('const v=<View class="animate-ping"/>;', more);
  tx('const w=<View class="animate-bounce"/>;', more);
  const moreCss = more.cssModule();
  assert.ok(moreCss.includes(frames.ping) && moreCss.includes('@keyframes lapis-bounce{'));
  assert.match(moreCss, /\{animation:lapis-bounce 1s infinite\}/);
  // the native side is unchanged: the animation field
  const native = createContext();
  tx('const v=<View class="animate-spin"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  // a theme animation carries native keyframe ids: native-only, with the position
  const theme = 'export default { keyframes: { wiggle: { "0%, 100%": { transform: "rotate(-3deg)" }, "50%": { transform: "rotate(3deg)" } } }, animation: { wiggle: "wiggle 1s ease-in-out infinite" } };';
  const themed = classContext('animate-wiggle', theme);
  assert.throws(() => themed.cssModule(), e => e instanceof CollectionError && /^app:c\.tsx:0:42: Web CSS extraction does not support 'animate-wiggle'/.test(e.message));
  assert.throws(() => themed.webModule(), CollectionError);
  assert.doesNotThrow(() => nativeModule(themed, { theme }));
});

test('transition-all maps all five native property groups to one Web transition', () => {
  const ctx = classContext('transition-all');
  assert.equal(ctx.reg.resolve('transition-all')[0].props.transition, 31);
  assert.doesNotThrow(() => ctx.webModule());
  tx('const v=<View class="transition-all"/>;', ctx);
  const atom = webAtoms(ctx).table['transition-all'][1];
  assert.ok(ctx.cssModule().includes('.' + atom + '{' + [
    'transition-property:background-color,color,border-color,opacity,box-shadow,transform,translate,scale,rotate,width,height',
    'transition-duration:var(--lapis-duration,var(--lapis-spring-duration,150ms))',
    'transition-timing-function:var(--lapis-ease,cubic-bezier(0.4,0,0.2,1))',
  ].join(';') + '}'));
});

// Single-side / single-corner radii are record fields (radiusTL/TR/BR/BL, mask4 9–12); a written corner wins over rounded-*.
test('single-corner radii: record fields, conflicts, Web CSS order and values, native class table', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  assert.deepEqual(propertyBits(rec('rounded-t-lg')), ['radiusTL', 'radiusTR']);
  assert.deepEqual(propertyBits(rec('rounded-s')), ['radiusTL', 'radiusBL']);
  assert.deepEqual(propertyBits(rec('rounded-ee-none')), ['radiusBR']);
  assert.deepEqual(propertyBits(rec('rounded-lg')), ['radius']);
  for (const cls of ['rounded-t-lg', 'rounded-bl-[3px]', 'rounded-e']) {
    assert.equal(webOf(rec(cls)), undefined, cls);
    assert.equal(reg.isWebOnly(cls), false, cls);
  }
  // conflicts: the same corner twice; the shorthand and a corner do not conflict; a corner after its side refines it
  assert.throws(() => reg.checkLiteral('rounded-t-lg rounded-t-sm'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('rounded-l rounded-s'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('rounded-bl rounded-l'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('rounded rounded-t-none'));
  assert.doesNotThrow(() => reg.checkLiteral('rounded-t-none rounded'));
  assert.doesNotThrow(() => reg.checkLiteral('rounded-l-xl rounded-tl-none'));
  assert.doesNotThrow(() => reg.checkLiteral('rounded-t-xl md:rounded-t-none hover:rounded-none'));
  // merging: the corner keeps its value whatever the order (Tailwind: the corner rules follow rounded-*)
  const merged = literal => reg.resolve(literal)[0].props;
  for (const lit of ['rounded-md rounded-b-none', 'rounded-b-none rounded-md']) {
    const p = merged(lit);
    assert.deepEqual([p.radius, p.radiusBR, p.radiusBL, (p.mask4 >>> BIT4.radiusTL) & 15], [6, 0, 0, 0b1100], lit);
  }
  // Web: border-*-radius per corner (scale values through the theme variables, arbitrary values plain), after the shorthand
  const ctx = createContext();
  tx('const v=<View class={["rounded-lg rounded-t-none", "rounded-br-[10px] rounded-bl-[0.25rem] rounded-ss-[1dpx]", "hover:rounded-full"]}/>;', ctx);
  const css = ctx.cssModule();
  assert.match(css, /\{border-top-left-radius:var\(--radius-none, 0px\)\}/);
  assert.match(css, /\{border-top-right-radius:var\(--radius-none, 0px\)\}/);
  assert.match(css, /\{border-bottom-right-radius:10px\}/);
  assert.match(css, /\{border-bottom-left-radius:0\.25rem\}/);
  assert.match(css, /\{border-top-left-radius:calc\(1px \/ var\(--lapis-dpr, 1\)\)\}/);
  assert.ok(css.indexOf('border-radius:var(--radius-lg') < css.indexOf('border-top-left-radius'), 'the corner rules follow the shorthand');
  assert.ok(css.lastIndexOf('border-bottom-left-radius') < css.indexOf(':where(:hover){border-radius'), 'a hover rounded-* follows (and resets) the corners');
  // logical corners are the physical ones (LTR)
  const logical = createContext();
  tx('const v=<View class="rounded-e-md rounded-es-sm"/>;', logical);
  const lcss = logical.cssModule();
  assert.match(lcss, /\{border-top-right-radius:var\(--radius-md, 0\.375rem\)\}/);
  assert.match(lcss, /\{border-bottom-right-radius:var\(--radius-md, 0\.375rem\)\}/);
  assert.match(lcss, /\{border-bottom-left-radius:var\(--radius-sm, 0\.125rem\)\}/);
  // native target: no Web-only error; run-time class strings keep the corner classes in the native class table
  const native = createContext();
  tx('const v=<View class="rounded-t-2xl bg-white"/>;', native);
  assert.doesNotThrow(() => nativeModule(native));
  const dyn = createContext();
  tx('const v=<View class={name.value}/>;\nconst words = ["flex", "rounded-tr-3xl"];', dyn);
  dyn.add([{ kind: 'use', feature: 'dynClass' }]);
  assert.match(nativeModule(dyn), /rounded-tr-3xl/);
});

// Align-* (vertical-align: field verticalAlign, 8 = a length in
// verticalAlignLen, px up), decoration-<style> / -<thickness> / -<colour> and underline-offset-* are native record fields
// (mask4 bits 13–17, not inherited); the Web gets the same CSS; nested <Text> stays nested spans and <Break/> is a br.
test('align-* / decoration-* / underline-offset-*: native fields, conflicts, Web CSS', () => {
  const reg = new StyleRegistry();
  const rec = cls => reg.token(cls, cls)[0].props;
  for (const [k, name] of ['baseline', 'sub', 'super', 'top', 'middle', 'bottom', 'text-top', 'text-bottom'].entries()) {
    const p = rec('align-' + name);
    assert.equal(p.verticalAlign, k, name);
    assert.deepEqual(propertyBits(p), ['verticalAlign'], name);
  }
  assert.deepEqual([rec('align-[3px]').verticalAlign, rec('align-[3px]').verticalAlignLen], [8, 3]);
  assert.equal(rec('-align-[2px]').verticalAlignLen, -2);
  for (const [k, name] of ['solid', 'double', 'dotted', 'dashed', 'wavy'].entries()) assert.equal(rec('decoration-' + name).textDecorationStyle, k, name);
  assert.equal(rec('decoration-2').textDecorationThickness, 2);
  assert.equal(rec('decoration-[3px]').textDecorationThickness, 3);
  assert.equal(rec('decoration-from-font').textDecorationThickness, -1);
  assert.equal(rec('decoration-red-500').textDecorationColor >>> 0, rec('text-red-500').color >>> 0);
  assert.equal(rec('underline-offset-4').textUnderlineOffset, 4);
  assert.equal(rec('underline-offset-auto').textUnderlineOffset, -32768);
  for (const bad of ['align-nope', 'decoration-nope', 'underline-offset-3x']) assert.throws(() => reg.token(bad, bad), UiStyleError, bad);
  assert.throws(() => reg.checkLiteral('align-sub align-super'), UiClassConflictError);
  assert.throws(() => reg.checkLiteral('decoration-dashed decoration-dotted'), UiClassConflictError);
  assert.doesNotThrow(() => reg.checkLiteral('underline decoration-red-500 decoration-wavy decoration-2 underline-offset-4 align-super hover:decoration-blue-500'));
  const ctx = createContext();
  tx('const v=<Text>a <Text class="align-super decoration-dashed decoration-2 underline-offset-4 decoration-red-500 underline">b</Text></Text>;', ctx);
  const css = ctx.cssModule();
  for (const rule of ['vertical-align:super', 'text-decoration-style:dashed', 'text-decoration-thickness:2px', 'text-underline-offset:4px', 'text-decoration-color:']) assert.ok(css.includes(rule), rule);
  const native = createContext();
  tx('const w=<Text class="whitespace-pre-line">a<Text class="align-[3px] decoration-from-font underline-offset-auto">b</Text>{"\\n"}c</Text>;', native);
  assert.doesNotThrow(() => nativeModule(native));
});

test('UI-V2-1: missing flex display is diagnosed on native static classes and leaves Web builds usable', () => {
  for (const [literal, token] of [['flex-col gap-2', 'flex-col'], ['p-2 md:flex-row', 'md:flex-row']]) {
    const { diagnostics } = viewClass(literal);
    assert.deepEqual(diagnostics.map(d => [d.moduleKey, d.pos]), [['app:c.tsx', 42]]);
    assert.match(diagnostics[0].message, new RegExp(`class '${token}' only applies to a flex container: add 'flex'`));
  }
  for (const literal of ['flex flex-col', 'flex-row flex', 'md:flex-row inline-flex', 'gap-2 p-2']) {
    assert.deepEqual(viewClass(literal).diagnostics, [], literal);
  }
  // Web records the words of both conditional branches for each single-element fixture.
  const words = body => [...tx(body).collections.find(c => c.kind === 'candidates').words].flatMap(w => w.split(' ')).sort();
  assert.deepEqual(words('const v=<View class={["gap-2", on.value && "md:flex-row"]}/>;'), ['gap-2', 'md:flex-row']);
  assert.deepEqual(words('const v=<View class={["flex-col", on.value ? "flex" : "p-2"]}/>;'), ['flex', 'flex-col', 'p-2']);
  // a runtime part might supply the display, and a component's class lands on one of its own elements: not judged
  assert.deepEqual(tx('const v=<View class={["flex-col", props.class]}/>;').warnings, []);
  assert.deepEqual(viewClass(({ b, tt, s, str, input }) =>
    b.arrayLit(tt.internArray(s), [str('flex-col'), input('propsClass', s)])).diagnostics, []);
  assert.deepEqual(tx('function Badge(props:{class?:string}){return <View class={["flex", props.class]}/>;}const b=<Badge class="flex-col"/>;').warnings, []);
  // Web compilation remains non-blocking
  assert.deepEqual(tx('const v=<View class="flex-col"/>;').collections.filter(c => c.kind === 'class'),
    [{ kind: 'class', literal: 'flex-col' }]);
});

test('phases are independent of rank and state bits on both targets', () => {
  const ctx = classContext('opacity-100 starting:opacity-0 ending:opacity-25');
  const reg = ctx.reg;
  assert.equal(reg.resolve('starting:opacity-0')[0].phase, 1);
  const end = reg.resolve('ending:opacity-25')[0];
  assert.deepEqual([end.phase,end.req,end.req2,end.rank], [2,0,0,0]);
  assert.throws(() => reg.resolve('starting:ending:opacity-0'), /contradictory/);
  const records = tableRecords(reg, reg.styleOf('opacity-100 starting:opacity-0 ending:opacity-25'));
  assert.deepEqual(records.map(r => [r.phase, r.props.opacity]), [[0, 1], [1, 0], [2, 0.25]]);
  tx('const v=<View class="opacity-100 starting:opacity-0 ending:opacity-25"/>;',ctx);
  assert.match(ctx.cssModule(), /@starting-style/);
  assert.match(ctx.cssModule(), /:where\(\[data-ending\]\)/);
});

test('overscroll utilities serialize both native axes and keep their CSS declarations', () => {
  const reg = new StyleRegistry();
  for (const [cls, x, y] of [['overscroll-auto', 0, 0], ['overscroll-contain', 1, 1],
    ['overscroll-none', 2, 2], ['overscroll-x-contain', 1, 0], ['overscroll-y-none', 0, 2]]) {
    const props = reg.token(cls, cls)[0].props;
    assert.equal(props.overscrollBehaviorX, x);
    assert.equal(props.overscrollBehaviorY, y);
    const bits = propertyBits(props);
    assert.equal(bits.includes('overscrollBehaviorX'), !cls.includes('-y-'));
    assert.equal(bits.includes('overscrollBehaviorY'), !cls.includes('-x-'));
    assert.equal(reg.isWebOnly(cls), false);
    assert.doesNotThrow(() => nativeModule(classContext(cls)));
  }
  for (const bad of ['overscroll-contain overscroll-none', 'overscroll-x-auto overscroll-none']) assert.throws(() => reg.checkLiteral(bad), UiClassConflictError);
  reg.checkLiteral('overscroll-none overscroll-x-auto');
  // one class per axis: the later of two sources replaces the axes it sets, whichever is the shorthand
  const { table } = webAtoms({ reg, cands: new Set(['overscroll-x-none', 'overscroll-auto']) });
  const [x, all] = ['overscroll-x-none', 'overscroll-auto'].map(cls => table[cls].filter((_, i) => i % 2 === 0));
  assert.equal(all.length, 2);assert.equal(x.length, 1);assert.ok(all.includes(x[0]));
  const ctx = createContext();
  tx('const v=<View class="overscroll-x-contain overscroll-y-none"/>;', ctx);
  assert.match(ctx.cssModule(), /overscroll-behavior-x:contain/);
  assert.match(ctx.cssModule(), /overscroll-behavior-y:none/);
});

test('only a written class can fail the CSS extraction; max-*-none, max-w steps and hover are valid CSS', () => {
  const ctx = createContext(parseTheme('export default { spacing: { lg: 24 } };\n'));
  tx('const names = ["zoom-in", "fade-in", "animate-in"];\nconst v=<View class="max-w-lg md:max-w-none max-h-none hover:bg-blue-500 group"><View class="group-hover:underline"/></View>;', ctx);
  const css = ctx.cssModule();
  for (const part of ['max-width:none', 'max-height:none', 'max-width:32rem']) assert.ok(css.includes(part), part);
  assert.doesNotMatch(css, /max-width:(auto|var\(--spacing-lg)/);
  for (const rule of css.split('\n').filter(line => line.includes(':hover'))) assert.match(rule, /^@media \(hover: hover\)\{/);
  tx('const w=<View class="animate-in"/>;', ctx);
  assert.throws(() => ctx.cssModule(), /Web CSS extraction does not support 'animate-in'/);
});

test('theme: an import without a semicolon does not swallow what follows it', () => {
  const theme = parseTheme('import type { Theme } from "@lapisui/core/native-test"\nimport {\n  semanticColors,\n} from "@lapisui/core/compiler-contracts"\nexport default { spacing: { gutter: 18 } };\n');
  assert.equal(theme.spacing.get('gutter'), 18);
});

test('Vite build: a class first seen after the styles were emitted stops the build (a source outside the root)', async () => {
  const { default: lapis } = await import('../dist/lapis-compiler/src/vite.js');
  const plugin = lapis({ theme: false });
  plugin.configResolved({ root: '/no-such-root', command: 'build' });
  plugin.buildStart.call({});
  plugin.load.call({}, plugin.resolveId('virtual:lapisui/styles.css'));
  const hook = { error: message => { throw new Error(message); }, warn() {}, addWatchFile() {} };
  assert.throws(() => plugin.transform.call(hook, 'import { View } from "@lapisui/core";\nexport const v = () => <View class="w-13"/>;\n', '/elsewhere/B.tsx'), /"w-13" after the styles were emitted; in vite\.config write lapis\(\{ include: \["\.","\.\.\/elsewhere"\] \}\)/);
});

test('lengths: every unit reaches the record of the native layout and the Web declaration as itself', () => {
  // class, then the mode and value of the record (UNIT), then the declaration on the Web
  const rows = [
    ['w-13', 'w', 1, 52, 'width:3.25rem'],
    ['h-[12px]', 'h', 1, 12, 'height:12px'],
    ['h-[1rem]', 'h', 1, 16, 'height:1rem'],
    ['h-[2dpx]', 'h', 1, 2, 'height:calc(2px / var(--lapis-dpr, 1))'],
    ['w-1/2', 'w', 2, 0.5, 'width:50%'],
    ['h-[50%]', 'h', 2, 0.5, 'height:50%'],
    ['w-fit', 'w', 3, 0, 'width:fit-content'],
    ['w-screen', 'w', 4, 1, 'width:100vw'],
    ['h-screen', 'h', 5, 1, 'height:100vh'],
    ...['vw', 'dvw', 'svw', 'lvw'].map(unit => [`h-[50${unit}]`, 'h', 4, 0.5, 'height:50vw']),
    ...['vh', 'dvh', 'svh', 'lvh'].map(unit => [`w-[50${unit}]`, 'w', 5, 0.5, 'width:50vh']),
    ['w-dvw', 'w', 4, 1, 'width:100vw'],
    ['h-dvh', 'h', 5, 1, 'height:100vh'],
    ['w-min', 'w', 6, 0, 'width:min-content'],
    ['w-max', 'w', 7, 0, 'width:max-content'],
    ['min-h-screen', 'minH', 5, 1, 'min-height:100vh'],
    ['max-w-[50vw]', 'maxW', 4, 0.5, 'max-width:50vw'],
    ['top-[10vh]', 'insetT', 5, 0.1, 'top:10vh'],
    ['-mt-[10vh]', 'marT', 5, -0.1, 'margin-top:-10vh'],
    ['mx-[10vw]', 'marL', 4, 0.1, 'margin-right:10vw;margin-left:10vw'],
    ['p-[10vh]', 'padT', 5, 0.1, 'padding-top:10vh;padding-right:10vh;padding-bottom:10vh;padding-left:10vh'],
    ['gap-[10vw]', 'gapX', 4, 0.1, 'column-gap:10vw;row-gap:10vw'],
  ];
  // calc: the terms are px, percent, vw, vh and rem
  const sums = [
    ['h-[calc(10vw+2px)]', [2, 0, 0.1, 0, 0], 'height:calc(2px + 10vw)'],
    ['h-[calc(50vh-1rem)]', [0, 0, 0, 0.5, -16], 'height:calc(50vh + -1rem)'],
    ['h-[calc(100%-10vh)]', [0, 1, 0, -0.1, 0], 'height:calc(100% + -10vh)'],
  ];
  const compiled = name => {
    const ctx = createContext();
    tx(`const v=<View class="${name}"/>;`, ctx);
    const css = ctx.cssModule();
    const atoms = webAtoms(ctx).table[name].filter((_, i) => i % 2);
    const web = atoms.map(atom => css.match(new RegExp('\\.' + atom + '\\{([^}]*)\\}'))[1]).join(';');
    return { props: ctx.reg.resolve(name)[0].props, calcs: ctx.reg.calcs.list, web };
  };
  for (const [name, field, mode, value, declaration] of rows) {
    const { props, web } = compiled(name);
    assert.deepEqual([props[field + 'Mode'], props[field], web], [mode, value, declaration], name);
  }
  for (const [name, terms, declaration] of sums) {
    const { props, calcs, web } = compiled(name);
    assert.deepEqual([props.hMode, calcs[props.h], web], [8, terms, declaration], name);
  }
});

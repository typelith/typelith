// @lith-internals
// Common interface of syntax macros: determinism, source text editing plus source map, collections, dependency sets; Node and Vite hosts are byte-identical.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform, createContext, COLLECTIONS, TransformError, decodeMappings } from '../dist/lapis-compiler/src/transform.js';
import { SourceEdits, Span } from '../../i18n/compiler/edits.ts';
import { candidateContributions } from '../dist/lapis-compiler/src/transform.js';
import lapis from '../dist/lapis-compiler/src/vite.js';

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
function examples() {
  const files = [];
  const walk = (dir) => { for (const name of readdirSync(dir).sort()) { const p = join(dir, name); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) files.push(p); } };
  for (const dir of ['examples/lapis-motion', 'tests/lapis/traces', 'tests/lapis/fixtures']) walk(join(ROOT, dir));
  return files;
}

test('source edits: nested spans, reordering, repeated spans, inserts at boundaries and the map of untouched text', () => {
  const text = 'let a = f(x, y);\nlet b = 2;\n';
  const e = new SourceEdits(text);
  const x = text.indexOf('x'), y = text.indexOf('y');
  e.replace(x, x + 1, ['X1']);
  // f(x, y) to g(y, x, x): reorder and repeat; inner edits still apply
  const call = text.indexOf('f(');
  e.replace(call, text.indexOf(');') + 1, ['g(', new Span(y, y + 1), ', ', new Span(x, x + 1), ', ', new Span(x, x + 1), ')']);
  e.insert(0, ['/*head*/'], null);
  const { code, map } = e.render({ source: 'a.ts' });
  assert.equal(code, '/*head*/let a = g(y, X1, X1);\nlet b = 2;\n');
  const lines = decodeMappings(map.mappings);
  // text inserted at the start is unmapped; the first mapping segment is on the original let
  assert.deepEqual(lines[0][0], [8, 0, 0, 0]);
  // the second line is unchanged: maps back word by word
  assert.deepEqual(lines[1].map((s) => [s[0], s[2], s[3]]), [[0, 1, 0], [4, 1, 4], [8, 1, 8]]);
  assert.deepEqual(map.sources, ['a.ts']);
  assert.equal(map.sourcesContent[0], text);
});

test('determinism: the same input gives byte-identical output, independent of what was transformed before', () => {
  const files = examples().slice(0, 12);
  const run = (order) => new Map(order.map((file) => { const text = readFileSync(file, 'utf8'); try { const r = transform({ file, text }); return [file, JSON.stringify([r.code, r.map, r.collections, r.deps])]; } catch (error) { assert.ok(error instanceof TransformError, file + ': ' + error); return [file, String(error)]; } }));
  const a = run(files), b = run([...files].reverse());
  for (const file of files) assert.equal(a.get(file), b.get(file), file);
});

test('untouched code stays byte-identical and the map retains every original source line', () => {
  assert.equal(transform({ file: 'plain.ts', text: 'const n = 1;\n// lapis is mentioned\n' }).code, 'const n = 1;\n// lapis is mentioned\n');
  let checked = 0;
  for (const file of examples()) {
    const text = readFileSync(file, 'utf8');
    let r;
    try { r = transform({ file, text }); } catch (error) { assert.ok(error instanceof TransformError, file + ': ' + error); continue; }
    assert.deepEqual(r.map.sourcesContent, [text], file);
    assert.deepEqual(r.map.sources, [file]);
    assert.deepEqual(r.deps, [file]);
    checked++;
  }
  assert.ok(checked > 30, String(checked));
});

test('the standalone candidate scan and JSX transform read the same original literals', () => {
  const ok = (file, text) => { try { transform({ file, text }); return true; } catch (error) { assert.ok(error instanceof TransformError, file + ': ' + error); return false; } };
  const inputs = examples().map((file) => ({ file, text: readFileSync(file, 'utf8') })).filter(({ file, text }) => ok(file, text)).slice(0, 8);
  assert.equal(inputs.length, 8);
  for (const input of inputs) {
    assert.deepEqual(candidateContributions(input), transform(input).collections.filter(c => c.kind === 'candidates'));
  }
});

test('Web preserves lexical component bindings for path imports and local imports', () => {
  const lapisIndex = join(ROOT, 'packages/lapis/src/index.ts');
  const resolve = (spec, from) => (spec === '@lapisui/core' || spec === '../lapis/src/index.ts' ? lapisIndex : undefined);
  const viaPath = transform({ file: join(ROOT, 'packages/x/a.tsx'), text: 'import { View } from "../lapis/src/index.ts";\nconst v = <View/>;\n', resolve });
  assert.match(viaPath.code, /jsx\(View/);
  const unresolved = transform({ file: join(ROOT, 'packages/x/a.tsx'), text: 'import { View } from "./elsewhere.ts";\nconst v = <View/>;\n' });
  assert.doesNotMatch(unresolved.code, /jsx\("view"/);
  assert.match(unresolved.code, /jsx\(View/);
});

test('Vite host: enforce pre, the same bytes as the Node host, collections as virtual modules', () => {
  const plugin = lapis({ include: [], theme: false });
  assert.equal(plugin.enforce, 'pre');
  plugin.configResolved({ root: ROOT, command: 'build' });
  plugin.buildStart.call({ addWatchFile() {} });
  const warnings = [];
  const ctxHook = { error(message) { throw new Error(message); }, warn(message) { warnings.push(message); }, addWatchFile() {} };
  let compared = 0;
  for (const file of examples().slice(0, 15)) {
    const text = readFileSync(file, 'utf8');
    let direct;
    try { direct = transform({ file, text, options: { collections: COLLECTIONS } }); } catch (error) {
      assert.ok(error instanceof TransformError, file + ': ' + error);
      assert.throws(() => plugin.transform.call(ctxHook, text, file), new RegExp(error.message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').slice(0, 60)));
      continue;
    }
    const viaVite = plugin.transform.call(ctxHook, text, file);
    assert.equal(viaVite.code, direct.code, file);
    assert.deepEqual(viaVite.map, direct.map, file);
    compared++;
  }
  assert.ok(compared > 0, 'no successful Vite transforms');
  // virtual modules of the collection: a program usable on the Web; transition-* / duration-* / ease-* are extracted on the Web too, only native-only animation such as theme keyframes is rejected by the Web CSS emitter
  const web = lapis({ include: ['tests/lapis/fixtures/vite/states.tsx'], theme: false });
  web.configResolved({ root: ROOT, command: 'build' });
  web.buildStart.call({ addWatchFile() {} });
  assert.equal(web.resolveId(COLLECTIONS), '\0' + COLLECTIONS);
  const css = web.resolveId(COLLECTIONS + '.css');
  assert.ok(css.endsWith('.css'));
  const js = web.load('\0' + COLLECTIONS);
  assert.match(js, /^import "virtual:lapisui\/styles\.css";/);
  assert.match(js, /registerWebClasses\(/);
  assert.match(web.load(css), /\.l[0-9a-z]+\{/);
  assert.match(plugin.load(css), /transition-property:/);
  const nativeOnly = lapis({ include: ['examples/lapis-motion/app.tsx'], theme: 'examples/lapis-motion/lith.theme.ts' });
  nativeOnly.configResolved({ root: ROOT, command: 'build' });
  nativeOnly.buildStart.call({ addWatchFile() {} });
  assert.throws(() => nativeOnly.load(css), /Web CSS extraction does not support/);
  // With theme disabled, lapis-motion fails on animate-wiggle before it can
  // contribute animate-in. Exercise the extraction phase independently of sample order.
  const nativeFile = join(ROOT, 'native-animation.tsx');
  const nativeText = 'import {View} from "@lapisui/core"; const v = <View class="animate-in"/>;';
  const native = transform({file:nativeFile, text:nativeText, options:{collections:COLLECTIONS}});
  assert.ok(native.collections.some(item => item.kind === 'class' && item.literal === 'animate-in'));
  // (a plugin of its own: a class that turns up after the styles were emitted is an error of its own)
  const later = lapis({ include: [], theme: false });
  later.configResolved({ root: ROOT, command: 'build' });
  later.buildStart.call({ addWatchFile() {} });
  assert.equal(later.transform.call(ctxHook, nativeText, nativeFile).code, native.code);
  assert.throws(() => later.load(css), /Web CSS extraction does not support 'animate-in'/);
  // files that are not macros are untouched
  assert.equal(plugin.transform.call(ctxHook, 'export const x = 1;\n', join(ROOT, 'x.ts')), null);
  assert.equal(plugin.transform.call(ctxHook, 'x', '\0virtual:other'), null);
});

test('Vite dev: a file whose collection entries change invalidates the virtual modules; unchanged entries do not', () => {
  const plugin = lapis({ include: [], theme: false });
  plugin.configResolved({ root: ROOT, command: 'serve' });
  const invalidated = [], sent = [];
  const modules = new Map([['\0' + COLLECTIONS, { id: 'js' }], ['/@lapisui/styles.css', { id: 'css' }]]);
  plugin.configureServer({ moduleGraph: { getModuleById: (id) => modules.get(id), invalidateModule: (m) => invalidated.push(m.id) }, ws: { send: (m) => sent.push(m.type) } });
  plugin.buildStart.call({ addWatchFile() {} });
  const hook = { error(m) { throw new Error(m); }, warn() {}, addWatchFile() {} };
  const file = join(ROOT, 'out', 'dev-app.tsx');
  plugin.transform.call(hook, 'import { View } from "@lapisui/core";\nconst v = <View class="p-2"/>;\n', file);
  assert.deepEqual(invalidated, ['js', 'css']);
  plugin.transform.call(hook, 'import { View } from "@lapisui/core";\nconst v = <View class="p-2"/>; const n = 1;\n', file);
  assert.deepEqual(invalidated, ['js', 'css'], 'same entries: no invalidation');
  plugin.transform.call(hook, 'import { View } from "@lapisui/core";\nconst v = <View class="p-4"/>;\n', file);
  assert.deepEqual(invalidated, ['js', 'css', 'js', 'css']);
  assert.deepEqual(sent, ['full-reload', 'full-reload']);
  assert.match(plugin.load('/@lapisui/styles.css'), /padding-top:var\(--spacing-4/);
});

test('collections: contributions are plain data, ordered as found; the emitters own the target rules', () => {
  const r = transform({ file: 'c.tsx', text: 'import { View, Icon } from "@lapisui/core";\nimport { styleOf } from "@lapisui/core/native-test";\nconst s = styleOf("p-2");\nconst v = <View class="flex"><Icon name="search"/></View>;\n' });
  assert.deepEqual(JSON.parse(JSON.stringify(r.collections)), r.collections);
  assert.deepEqual(r.collections.map((c) => c.kind), ['candidates', 'class']);
  assert.deepEqual(r.collections[0].words, ['p-2', 'flex', 'search']);
  const ctx = createContext();
  ctx.add(r.collections);
  assert.match(ctx.webModule(), /registerWebClasses/);
  assert.match(ctx.cssModule(), /display:flex/);
  assert.throws(() => ctx.add([{ kind: 'nope' }]), /unknown contribution kind/);
});

// Font metadata (TTF / OTF / TTC / WOFF / WOFF2, variable fonts, italic / oblique, width, damaged files),
// handles of font imports (native / Web), theme fonts (import, family numbers, Web font stack, errors), registration in the style module (registerFontFamilies), Web @font-face
// (registerWebFonts).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fontInfo, FontError } from '../dist/lapis-compiler/src/fonts.js';
import { describeAsset, assetConstName } from '../dist/lapis-compiler/src/assets.js';
import { loadTheme, parseTheme, ThemeError } from '../dist/lapis-compiler/src/theme.js';
import { StyleRegistry, BIT4, webOf } from '../dist/lapis-compiler/src/style.js';
import { transform } from '../dist/lapis-compiler/src/transform.js';
import { createContext, nativeModule } from './support/native-module.mjs';
import lapis from '../dist/lapis-compiler/src/vite.js';
import { buildFont, woff2Of, woff1Of, collectionOf, APP_SANS } from '../../../tests/lapis/assets-app/gen-fonts.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TMP = path.join(ROOT, 'out', 'lapis-compiler-fonts');

const face = (over) => ({ index: 0, family: 'App Sans', subfamily: 'Regular', weight: 400, weightMax: 400, style: 'normal', stretch: 100, stretchMax: 100, ...over });

test('font metadata: family, weight, style, width; variable axes; typographic names; TTC; WOFF / WOFF2 read the same', () => {
  const regular = buildFont(APP_SANS.regular);
  assert.deepEqual(fontInfo(regular), { format: 'truetype', faces: [face()] });
  assert.deepEqual(fontInfo(buildFont(APP_SANS.bold)).faces[0], face({ subfamily: 'Bold', weight: 700, weightMax: 700 }));
  assert.deepEqual(fontInfo(buildFont(APP_SANS.italic)).faces[0], face({ subfamily: 'Italic', style: 'italic' }));
  assert.equal(fontInfo(buildFont({ family: 'O', oblique: true })).faces[0].style, 'oblique');
  assert.deepEqual(fontInfo(buildFont({ family: 'C', widthClass: 3 })).faces[0].stretch, 75);
  // variable font: ranges of the wght / wdth axes
  const v = fontInfo(buildFont({ family: 'Var', variable: { wght: [100, 400, 900], wdth: [75, 100, 125] } })).faces[0];
  assert.deepEqual([v.weight, v.weightMax, v.stretch, v.stretchMax], [100, 900, 75, 125]);
  // name 16 / 17 (typographic) take priority over 1 / 2
  const t = fontInfo(buildFont({ family: 'Inter Display SemiBold', subfamily: 'Regular', weight: 600, typographic: { family: 'Inter Display', subfamily: 'SemiBold' } })).faces[0];
  assert.deepEqual([t.family, t.subfamily, t.weight], ['Inter Display', 'SemiBold', 600]);
  // TTC: one entry per face
  const ttc = fontInfo(collectionOf([regular, buildFont(APP_SANS.bold)]));
  assert.equal(ttc.format, 'collection');
  assert.deepEqual(ttc.faces.map((f) => [f.index, f.weight]), [[0, 400], [1, 700]]);
  // WOFF2 / WOFF: the same tables are read after decompression
  assert.deepEqual(fontInfo(woff2Of(regular)), { format: 'woff2', faces: [face()] });
  assert.deepEqual(fontInfo(woff1Of(buildFont(APP_SANS.italic))), { format: 'woff', faces: [face({ subfamily: 'Italic', style: 'italic' })] });
  // damaged
  assert.throws(() => fontInfo(Buffer.from('nope')), FontError);
  assert.throws(() => fontInfo(regular.subarray(0, 40)), /truncated|outside|damaged/);
  const w2 = Buffer.from(woff2Of(regular));
  w2.write('ttcf', 4, 'latin1');
  assert.throws(() => fontInfo(w2), /WOFF2 font collections are not supported/);
  const broken = Buffer.from(woff2Of(regular));
  broken.fill(0x55, 60);
  assert.throws(() => fontInfo(broken), /WOFF2|damaged|family/);
});

/** An app package: package.json, font files, theme */
function project(tag, theme) {
  const dir = path.join(TMP, tag);
  fs.rmSync(dir, { recursive: true, force: true });
  const put = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  put('package.json', JSON.stringify({ name: 'font-app', private: true }));
  put('fonts/AppSans-Regular.ttf', buildFont(APP_SANS.regular));
  put('fonts/AppSans-Bold.woff2', woff2Of(buildFont(APP_SANS.bold)));
  put('fonts/AppSans-Italic.woff', woff1Of(buildFont(APP_SANS.italic)));
  put('fonts/Mono.ttf', buildFont({ family: 'Code Mono', advance: 600 }));
  put('fonts/Display.ttf', buildFont({ family: 'Display', variable: { wght: [100, 400, 900] } }));
  put('fonts/Pair.ttc', collectionOf([buildFont({ family: 'Pair' }), buildFont({ family: 'Pair', subfamily: 'Bold', weight: 700 })]));
  if (theme !== undefined) put('lith.theme.ts', theme);
  // the macro project's reader: the theme sits in /app, the handle is the package path
  const readAsset = (file) => ({ uri: file.slice('/app'.length), bytes: fs.readFileSync(path.join(dir, file.slice('/app'.length))) });
  return { dir, put, readAsset, file: (rel) => path.join(dir, rel) };
}

const THEME = [
  'import type { Theme } from "@lapisui/core/native-test";',
  'import regular from "./fonts/AppSans-Regular.ttf";',
  'import bold from "./fonts/AppSans-Bold.woff2";',
  "import italic from './fonts/AppSans-Italic.woff';",
  'import mono from "./fonts/Mono.ttf";',
  'import display from "./fonts/Display.ttf";',
  'import pair from "./fonts/Pair.ttc";',
  'export default {',
  '  colors: { brand: "#123456" },',
  '  fontFamily: { code: ["JetBrains Mono", "monospace"] },',
  '  fonts: { sans: [regular, bold, italic], mono: mono, display: [display], code: [mono], pair: [pair] },',
  '} satisfies Theme;',
  '',
].join('\n');

test('theme fonts: imports resolve next to the theme, family numbers, Web stacks, errors', () => {
  const p = project('theme', THEME);
  const th = parseTheme(THEME, { file: p.file('lith.theme.ts'), root: p.dir });
  assert.deepEqual([...th.fonts.keys()], ['sans', 'mono', 'display', 'code', 'pair']);
  assert.deepEqual(th.fonts.get('sans').map((a) => [a.path, a.format, a.faces[0].weight, a.faces[0].style]), [
    ['/fonts/AppSans-Regular.ttf', 'truetype', 400, 'normal'], ['/fonts/AppSans-Bold.woff2', 'woff2', 700, 'normal'], ['/fonts/AppSans-Italic.woff', 'woff', 400, 'italic'],
  ]);
  assert.equal(th.colors.get('brand').light, 0x123456ff, 'the rest of the theme still parses');
  const reg = new StyleRegistry(th);
  const props = (cls) => reg.token(cls, cls)[0].props;
  // sans 0 (global default), mono 1, others from 2 (declaration order)
  for (const [cls, id] of [['font-sans', 0], ['font-mono', 1], ['font-display', 2], ['font-code', 3], ['font-pair', 4]]) {
    const pr = props(cls);
    assert.deepEqual([pr.fontFamily, pr.mask4 & (1 << BIT4.fontFamily)], [id, 1 << BIT4.fontFamily], cls);
    assert.ok(webOf(pr)['font-family'].startsWith(`"lith-font-${cls.slice(5)}", `), cls);
    assert.equal(reg.isWebOnly(cls), false, cls);
  }
  // Web fallback stack: a same-named fontFamily, else the default sans stack
  assert.equal(webOf(props('font-code'))['font-family'], '"lith-font-code", "JetBrains Mono", monospace');
  assert.match(webOf(props('font-display'))['font-family'], /^"lith-font-display", ui-sans-serif/);
  assert.deepEqual([...reg.scales.fonts].map(([n, f]) => [n, f.id, f.mono]), [['sans', 0, false], ['mono', 1, true], ['display', 2, false], ['code', 3, true], ['pair', 4, false]]);
  // errors
  const bad = (text, re) => assert.throws(() => parseTheme(text, { file: p.file('lith.theme.ts'), root: p.dir }), (e) => e instanceof ThemeError && re.test(e.message), text);
  bad('export default { fonts: { sans: nothing } };', /'nothing' is not a literal or an imported name/);
  bad('import x from "./fonts/missing.ttf";\nexport default { fonts: { sans: [x] } };', /cannot find the asset/);
  bad('import x from "./a.png";\nexport default { fonts: { sans: [x] } };', /not a font/);
  bad('import x from "./fonts/Mono.ttf";\nexport default { fonts: { Sans: [x] } };', /not a usable class name/);
  bad('import x from "./fonts/Mono.ttf";\nexport default { fonts: { sans: [] } };', /must be a font import/);
  bad('import x from "./fonts/Mono.ttf";\nexport default { fonts: { sans: ["Inter"] } };', /must be a font import/);
  p.put('fonts/bad.ttf', 'not a font at all');
  bad('import x from "./fonts/bad.ttf";\nexport default { fonts: { sans: [x] } };', /bad\.ttf is not a TrueType/);
  assert.throws(() => parseTheme('import x from "./fonts/Mono.ttf";\nexport default { fonts: { sans: [x] } };'), /font imports need the theme file's path/);
  // a theme without fonts is unaffected (imported names are only used in fonts)
  assert.equal(parseTheme('import type { Theme } from "@lapisui/core/native-test";\nexport default { spacing: { 18: 72 } } satisfies Theme;\n').fonts.size, 0);
});

test('the styles module registers the theme font families; the Web module writes @font-face with URL handles', () => {
  const p = project('modules', THEME);
  const th = parseTheme(THEME, { file: p.file('lith.theme.ts'), root: p.dir });
  const native = nativeModule(createContext(th), { theme: THEME, readAsset: p.readAsset });
  const line = native.split('\n').find((l) => l.startsWith('registerFontFamilies('));
  assert.ok(line, native);
  const families = JSON.parse(JSON.parse(line.slice('registerFontFamilies('.length, -2)));
  assert.deepEqual(families.map((f) => [f.id, f.mono, f.faces.length]), [[0, false, 3], [1, true, 1], [2, false, 1], [3, true, 1], [4, false, 2]]);
  assert.deepEqual(families[0].faces[2], { path: '/fonts/AppSans-Italic.woff', index: 0, weight: [400, 400], style: 'italic', stretch: [100, 100] });
  assert.deepEqual(families[2].faces[0].weight, [100, 900], 'variable range');
  assert.deepEqual(families[4].faces.map((f) => [f.path, f.index, f.weight[0]]), [['/fonts/Pair.ttc', 0, 400], ['/fonts/Pair.ttc', 1, 700]]);
  assert.ok(!nativeModule(createContext(parseTheme('export default {};')), { theme: 'export default {};' }).includes('registerFontFamilies'), 'no theme fonts, no registration');
  const web = createContext(th).webModule('@lapisui/core/web', { dev: true });
  assert.match(web, /^import \{ registerWebClasses, registerWebFonts \} from "@lapisui\/core\/web";$/m);
  assert.ok(web.includes(`import __lapis_asset0 from ${JSON.stringify(p.file('fonts/AppSans-Regular.ttf') + '?url')};`), web);
  const call = web.split('\n').find((l) => l.startsWith('registerWebFonts('));
  assert.match(call, /\{ family: "lith-font-sans", src: __lapis_asset0, format: "truetype", weight: "400", style: "normal", stretch: "100%" \}/);
  assert.match(call, /\{ family: "lith-font-sans", src: __lapis_asset1, format: "woff2", weight: "700", style: "normal", stretch: "100%" \}/);
  assert.match(call, /format: "woff", weight: "400", style: "italic"/);
  assert.match(call, /\{ family: "lith-font-display", src: __lapis_asset\d, format: "truetype", weight: "100 900"/);
  assert.ok(!call.includes('Pair.ttc') && !call.includes('lith-font-pair'), 'TTC is not usable on the Web');
  // a theme with sans: it is also the page default font
  assert.ok(call.endsWith(`], ${JSON.stringify(th.fonts && new StyleRegistry(th).scales.fontFamily.get('sans'))});`), call);
  assert.ok(!createContext(parseTheme('export default {};')).webModule('@lapisui/core/web').includes('registerWebFonts'));
});

test('font imports expose URLs and retain face metadata at compile time', () => {
  const p = project('handle');
  const text = 'import bold from "../fonts/AppSans-Bold.woff2";\nimport pair from "../fonts/Pair.ttc";\nexport const f = [bold, pair];\n';
  const file = p.file('src/fonts.ts');
  const r = transform({ file, text, options: { root: p.dir, collections: './__c.ts' } });
  const ctx = createContext();
  ctx.add(r.collections);
  const native = nativeModule(ctx);
  const web = ctx.webModule('@lapisui/core/web', { dev: true });
  for (const { asset, name } of r.collections.filter(c => c.kind === 'asset')) {
    assert.equal(name, assetConstName(asset.path));
    assert.ok(!native.includes(name), 'native keeps the import itself; the prelude registers nothing for it');
    assert.ok(web.includes(`export const ${name} = __lapis_asset`));
  }
  assert.deepEqual(ctx.assets.get(assetConstName('/fonts/Pair.ttc')).faces.map(f => [f.index, f.family, f.weight]), [[0, 'Pair', 400], [1, 'Pair', 700]]);
  assert.deepEqual(ctx.assets.get(assetConstName('/fonts/AppSans-Bold.woff2')).faces, [face({ subfamily: 'Bold', weight: 700, weightMax: 700 })]);
});

test('the macro registers theme fonts without a packaging plugin', () => {
  const p = project('plugin', THEME);
  const { theme } = loadTheme({ entry: p.file('src/app.tsx'), root: p.dir });
  assert.match(nativeModule(createContext(theme), { theme: THEME, readAsset: p.readAsset }), /^registerFontFamilies\(/m);
  fs.rmSync(p.file('lith.theme.ts'));
  const empty = loadTheme({ entry: p.file('src/app.tsx'), root: p.dir });
  assert.doesNotMatch(nativeModule(createContext(empty.theme)), /^registerFontFamilies\(/m);
});

test('theme fonts read through the macro project (virtual /@app, asset URIs), not the host fs', () => {
  const dir = '/@app';
  const bytes = { [`${dir}/fonts/AppSans-Regular.ttf`]: buildFont(APP_SANS.regular), [`${dir}/fonts/AppSans-Bold.woff2`]: woff2Of(buildFont(APP_SANS.bold)) };
  const files = new Map([
    [`${dir}/package.json`, '{"name":"app"}'],
    [`${dir}/lith.theme.ts`, 'import r from "./fonts/AppSans-Regular.ttf";\nimport b from "./fonts/AppSans-Bold.woff2";\nexport default { fonts: { sans: [r], brand: [b] } };'],
  ]);
  const read = [];
  const readAsset = (file) => { read.push(file); return bytes[file] === undefined ? undefined : { uri: `asset://id-${path.basename(file)}`, bytes: bytes[file] }; };
  const { theme } = loadTheme({ entry: `${dir}/_`, root: dir, base: dir, readText: (f) => files.get(f), readAsset });
  assert.deepEqual([...theme.fonts.keys()], ['sans', 'brand']);
  const [sans] = theme.fonts.get('sans');
  assert.equal(sans.path, 'asset://id-AppSans-Regular.ttf');
  assert.deepEqual(sans.faces, [face()]);
  assert.equal(theme.fonts.get('brand')[0].format, 'woff2');
  assert.deepEqual(read.sort(), [`${dir}/fonts/AppSans-Bold.woff2`, `${dir}/fonts/AppSans-Regular.ttf`]);
  // a missing font is still an error naming the file
  files.set(`${dir}/lith.theme.ts`, 'import r from "./fonts/missing.ttf";\nexport default { fonts: { sans: [r] } };');
  assert.throws(() => loadTheme({ entry: `${dir}/_`, root: dir, base: dir, readText: (f) => files.get(f), readAsset }), /cannot find the asset \/@app\/fonts\/missing\.ttf/);
});

test('Vite: the theme fonts become @font-face with ?url handles', () => {
  const p = project('vite', THEME);
  p.put('src/main.ts', 'import "virtual:lapisui/styles";\n');
  const plug = lapis({ include: ['src'] });
  plug.configResolved({ root: p.dir, command: 'build' });
  plug.buildStart.call({ addWatchFile() {} });
  const mod = plug.load('\0virtual:lapisui/styles');
  assert.ok(mod.includes(`from ${JSON.stringify(p.file('fonts/AppSans-Bold.woff2') + '?url')};`), mod);
  assert.match(mod, /^registerWebFonts\(\[/m);
});

function viteFixture(p) {
  const watched = new Set(), sent = [], hook = { warn() {}, error(m) { throw new Error(m); }, addWatchFile(f) { watched.add(f); } };
  const theme = p.file('lith.theme.ts'), css = '/@lapisui/styles.css';
  const start = (command, server) => {
    const plug = lapis({ include: ['src'] });
    plug.configResolved({ root: p.dir, command });
    if (server) plug.configureServer(server);
    plug.buildStart.call(hook);
    return plug;
  };
  const cold = command => { const plug = start(command); return [plug.load.call(hook, css), plug.load.call(hook, '\0virtual:lapisui/styles')]; };
  const server = { moduleGraph: { getModuleById() {}, invalidateModule() {}, invalidateAll() { sent.push('invalidated'); } }, ws: { send(m) { sent.push(m.type); } } };
  return { watched, sent, hook, theme, css, start, cold, server };
}

test('Vite: a changed theme or preset is what the next build and the running server compile with', () => {
  const p = project('vite-theme', 'export default { extends: ["kit/theme"], colors: { brand: "#112233" } };');
  const manifest = p.put('node_modules/kit/package.json', '{"name":"kit","exports":{"./theme":"./theme.ts"}}');
  const js = p.put('node_modules/kit/theme.js', 'export default { colors: { base: "#ffeedd" } };');
  const preset = p.put('node_modules/kit/theme.ts', 'export default { colors: { base: "#445566" } };');
  const main = p.put('src/main.tsx', 'import {View} from "@lapisui/core";\nexport const v = <View class="bg-brand border-base"/>;\n');
  const { watched, sent, hook, theme, css, start, cold, server } = viteFixture(p);
  const build = start('build'), serve = start('serve', server);
  assert.ok(watched.has(theme) && watched.has(preset));
  assert.match(serve.load.call(hook, css), /#112233ff/);
  for (const [file, text] of [[theme, 'export default { extends: ["kit/theme"], colors: { brand: "#abcdef" } };'], [preset, 'export default { colors: { base: "#abcdef" } };'],
    [manifest, '{"name":"kit","exports":{"./theme":"./theme.js"}}'],
    [js, 'export default { colors: { base: "#fedcba", added: "#010203" } };']]) {
    p.put(path.relative(p.dir, file), text);
    build.buildStart.call(hook);
    serve.watchChange(file);
    assert.deepEqual(sent.splice(0), ['invalidated', 'full-reload']);
    for (const [plug, command] of [[build, 'build'], [serve, 'serve']]) assert.deepEqual([plug.load.call(hook, css), plug.load.call(hook, '\0virtual:lapisui/styles')], cold(command));
  }
  assert.match(serve.load.call(hook, css), /#fedcbaff/);
  const use = name => serve.transform.call(hook, `import {View} from "@lapisui/core";\nexport const v = <View class="bg-${name}"/>;\n`, main);
  assert.ok(use('added'));
  p.put('lith.theme.ts', 'export default { colors: { oops');serve.watchChange(theme);assert.throws(() => use('brand'));
  p.put('lith.theme.ts', 'export default { colors: { brand: "#112233" } };');serve.watchChange(theme);
  assert.ok(use('brand'));assert.throws(() => use('added') && serve.load.call(hook, css));
  serve.watchChange(main);assert.deepEqual(sent.slice(-1), ['full-reload']);
});

test('Vite: creating a higher-priority preset makes a warm build match a cold build', () => {
  const p = project('vite-preset-create', 'export default { extends: ["kit/theme"] };');
  p.put('node_modules/kit/package.json', '{"name":"kit"}');
  p.put('node_modules/kit/theme.js', 'export default { colors: { base: "#445566" } };');
  p.put('src/main.tsx', 'import {View} from "@lapisui/core";\nexport const v = <View class="bg-base"/>;\n');
  const { watched, hook, css, start, cold } = viteFixture(p);
  const build = start('build');
  assert.match(build.load.call(hook, css), /--color-base:#445566ff/);
  assert.ok(watched.has(p.file('node_modules/kit/theme.ts')));
  p.put('node_modules/kit/theme.ts', 'export default { colors: { base: "#abcdef" } };');
  build.buildStart.call(hook);
  const warm = [build.load.call(hook, css), build.load.call(hook, '\0virtual:lapisui/styles')];
  assert.match(warm[0], /--color-base:#abcdefff/);
  assert.deepEqual(warm, cold('build'));
});

test('Vite: a discovered theme is still watched after loading CSS without it', () => {
  const p = project('vite-theme-recreate', 'export default { colors: { white: "#112233" } };');
  p.put('src/main.tsx', 'import {View} from "@lapisui/core";\nexport const v = <View class="bg-white"/>;\n');
  const { watched, sent, hook, theme, css, start, server } = viteFixture(p);
  const serve = start('serve', server);
  assert.match(serve.load.call(hook, css), /--color-white:#112233ff/);
  fs.rmSync(theme);
  serve.watchChange(theme);
  assert.deepEqual(sent.splice(0), ['invalidated', 'full-reload']);
  watched.clear();
  assert.match(serve.load.call(hook, css), /--color-white:#ffffffff/);
  assert.ok(watched.has(theme));
  p.put('lith.theme.ts', 'export default { colors: { white: "#778899" } };');
  serve.watchChange(theme);
  assert.deepEqual(sent.splice(0), ['invalidated', 'full-reload']);
  assert.match(serve.load.call(hook, css), /--color-white:#778899ff/);
});

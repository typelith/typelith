import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transform, TransformError, decodeMappings } from '../dist/lapis-compiler/src/transform.js';
import { createContext, nativeModule } from './support/native-module.mjs';
import {
  assetKind, mentionsAssets, imageInfo, fontFormat, locatorOf, describeAsset,
  assetConstName, variantFile, AssetError,
} from '../dist/lapis-compiler/src/assets.js';
import { buildFont } from '../../../tests/lapis/assets-app/gen-fonts.mjs';
import lapis from '../dist/lapis-compiler/src/vite.js';
import { createResolver } from '../dist/lapis-compiler/src/macro/resolve.js';

import { encodePng } from '../../compiler/src/driver/inspector/png.ts';

const ROOT = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TMP = path.join(ROOT, 'out', 'lapis-compiler-assets');

/** A real PNG (RGBA8, colored by coordinates and seed). */
function png(w, h, seed = 0) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    data.set([(x * 40 + seed) & 255, (y * 40 + seed * 3) & 255, (seed * 7) & 255, 255], (y * w + x) * 4);
  }
  return Buffer.from(encodePng({ w, h, data }));
}

/** An app package: package.json, images and variants, a font, SVG, data files, and a third-party package in node_modules. */
function project(tag) {
  const dir = path.join(TMP, tag);
  fs.rmSync(dir, { recursive: true, force: true });
  const put = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  put('package.json', JSON.stringify({ name: 'demo-app', private: true }));
  put('images/hero.png', png(4, 2, 1));
  put('images/hero@2x.png', png(8, 4, 2));
  put('images/hero@3x.png', png(12, 6, 3));
  put('images/hero.dark.png', png(4, 2, 4));
  put('images/hero.dark@2x.png', png(8, 4, 5));
  put('images/solo.png', png(3, 3, 6));
  put('fonts/Inter.ttf', buildFont({ family: 'Inter', subfamily: 'Regular', weight: 400 }));
  put('art/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>\n');
  put('data/seed.db', Buffer.from('SQLite format 3\0' + 'x'.repeat(200)));
  put('node_modules/icon-kit/package.json', JSON.stringify({ name: 'icon-kit' }));
  put('node_modules/icon-kit/img/star.png', png(2, 2, 7));
  put('node_modules/@acme/brand/package.json', JSON.stringify({ name: '@acme/brand' }));
  put('node_modules/@acme/brand/logo.png', png(5, 1, 8));
  return { dir, put, file: (rel) => path.join(dir, rel) };
}

const SOURCE = [
  'import { View, Image } from "@lapisui/core";',
  'import hero from "../images/hero.png";',
  'import solo from "../images/solo.png";',
  'import inter from "../fonts/Inter.ttf";',
  'import logo from "../art/logo.svg";',
  'import seed from "../data/seed.db" with {',
  '  type: "bytes"',
  '};',
  'import star from "icon-kit/img/star.png";',
  'import brand from "@acme/brand/logo.png";',
  'export const all = [hero, solo, inter, logo, seed, star, brand];',
  'export const App = () => <View><Image src={hero} /></View>;',
  '',
].join('\n');

test('asset kinds, the cheap pre-scan and the header readers', () => {
  assert.equal(assetKind('./a.PNG'), 'image');
  assert.equal(assetKind('./a.jpeg?x'), 'image');
  assert.equal(assetKind('./a.woff2'), 'font');
  assert.equal(assetKind('./a.svg'), 'svg');
  assert.equal(assetKind('./a.db'), 'bytes');
  assert.equal(assetKind('./a.db', 'bytes'), 'bytes');
  assert.equal(assetKind('./a.png', 'bytes'), 'bytes');
  assert.equal(assetKind('./a.ts'), undefined);
  assert.ok(mentionsAssets('import a from "./x.png";'));
  assert.ok(mentionsAssets('import a from "./x.db";'));
  assert.ok(mentionsAssets("import a from './x.db' with { type: 'bytes' };"));
  assert.ok(!mentionsAssets('import a from "./x.ts";'));
  assert.deepEqual(imageInfo(png(7, 3)), { format: 'png', width: 7, height: 3 });
  // JPEG: SOI, APP0, SOF0 (h = 0x0102, w = 0x0304)
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 1, 2, 3, 4, 3, 0, 0, 0, 0, 0]);
  assert.deepEqual(imageInfo(jpeg), { format: 'jpeg', width: 0x0304, height: 0x0102 });
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([10, 0, 20, 0])]);
  assert.deepEqual(imageInfo(gif), { format: 'gif', width: 10, height: 20 });
  const riff = (chunk, body) => { const b = Buffer.alloc(40); b.write('RIFF', 0); b.write('WEBP', 8); b.write(chunk, 12); body(b); return b; };
  assert.deepEqual(imageInfo(riff('VP8X', (b) => { b.writeUIntLE(99, 24, 3); b.writeUIntLE(49, 27, 3); })), { format: 'webp', width: 100, height: 50 });
  assert.deepEqual(imageInfo(riff('VP8 ', (b) => { b[23] = 0x9d; b[24] = 1; b[25] = 0x2a; b.writeUInt16LE(30, 26); b.writeUInt16LE(40, 28); })), { format: 'webp', width: 30, height: 40 });
  // VP8L: 14-bit width - 1 and height - 1 (here 15 and 7)
  assert.deepEqual(imageInfo(riff('VP8L', (b) => { b[20] = 0x2f; const bits = 15 | (7 << 14); b.writeUInt32LE(bits, 21); })), { format: 'webp', width: 16, height: 8 });
  assert.equal(imageInfo(Buffer.from('not an image')), undefined);
  assert.equal(fontFormat(Buffer.from('OTTO')), 'opentype');
  assert.equal(fontFormat(Buffer.from('wOF2')), 'woff2');
  assert.equal(fontFormat(Buffer.from('nope')), undefined);
  assert.equal(variantFile('/a/b.c/hero.png', 2, true), '/a/b.c/hero.dark@2x.png');
});

test('imports expose URLs from the collection module: package paths, metadata, variants, third-party packages', () => {
  const p = project('handles');
  const file = p.file('src/app.tsx');
  const r = transform({ file, text: SOURCE, options: { root: p.dir, collections: './__c.ts' } });
  const lines = r.code.split('\n');
  assert.deepEqual(r.map.sourcesContent, [SOURCE]);
  const mappings = decodeMappings(r.map.mappings);
  for (const [original, local, path] of [
    [1, 'hero', '/images/hero.png'], [2, 'solo', '/images/solo.png'], [3, 'inter', '/fonts/Inter.ttf'],
    [4, 'logo', '/art/logo.svg'], [5, 'seed', '/data/seed.db'], [8, 'star', '/~/icon-kit/img/star.png'],
    [9, 'brand', '/~/@acme/brand/logo.png'],
  ]) {
    const index = lines.indexOf(`import { ${assetConstName(path)} as ${local} } from "./__c.ts";`);
    assert.ok(index >= 0, local);
    assert.deepEqual(mappings[index][0], [0, 0, original, 0], local);
  }
  assert.doesNotMatch(r.code, /with\s*\{/);
  assert.ok(!r.code.includes('.png"'), 'no import of an image file is left for the checker');
  assert.ok(!r.deps.some((d) => d.endsWith('.png')), 'asset files are not macro deps (changing one does not recompile)');
  const assets = r.collections.filter((c) => c.kind === 'asset');
  assert.deepEqual(assets.map((c) => [c.asset.kind, c.asset.path]), [
    ['image', '/images/hero.png'], ['image', '/images/solo.png'], ['font', '/fonts/Inter.ttf'], ['svg', '/art/logo.svg'], ['bytes', '/data/seed.db'],
    ['image', '/~/icon-kit/img/star.png'], ['image', '/~/@acme/brand/logo.png'],
  ]);
  const hero = assets[0].asset;
  assert.equal(hero.width, 4);
  assert.equal(hero.height, 2);
  assert.match(hero.hash, /^[0-9a-f]{16}$/);
  assert.deepEqual(hero.variants.map((v) => [v.path, v.scale, v.dark, v.width, v.height]), [
    ['/images/hero.png', 1, false, 4, 2], ['/images/hero@2x.png', 2, false, 8, 4], ['/images/hero@3x.png', 3, false, 12, 6],
    ['/images/hero.dark.png', 1, true, 4, 2], ['/images/hero.dark@2x.png', 2, true, 8, 4],
  ]);
  assert.deepEqual(assets[1].asset.variants.map((v) => v.path), ['/images/solo.png']);
  assert.equal(assets[4].asset.size, fs.statSync(p.file('data/seed.db')).size);
  assert.equal(assets[4].asset.variants, undefined);
  assert.deepEqual(r.warnings, []);
  // determinism: the same input, the same bytes
  assert.equal(transform({ file, text: SOURCE, options: { root: p.dir, collections: './__c.ts' } }).code, r.code);
  // no root from the host: the importing file's nearest package.json is the app
  assert.deepEqual(transform({ file, text: SOURCE, options: { collections: './__c.ts' } }).collections.filter((c) => c.kind === 'asset').map((c) => c.asset.path), assets.map((c) => c.asset.path));

  // the collection module per backend
  const ctx = createContext();
  ctx.add(r.collections);
  const native = nativeModule(ctx);
  const web = ctx.webModule('@lapisui/core/web', { dev: true });
  const urls = [...web.matchAll(/^import (__lapis_asset\d+) from "([^"]+)\?url";$/gm)];
  assert.equal(urls.length, 7);
  for (const { name, asset } of assets) {
    assert.ok(!native.includes(name), 'native keeps the import itself; the prelude registers nothing for it');
    const hit = urls.find(([, , source]) => source === asset.source);
    assert.ok(hit, asset.source);
    assert.ok(web.includes(`export const ${name} = ${hit[1]};`));
  }
  assert.ok(web.indexOf('import __lapis_asset') < web.indexOf('registerWebClasses('), 'imports come first');
});

test('build failures name the import: missing file, unknown format, case mismatch, wrong import shape, outside any package', () => {
  const p = project('errors');
  const file = p.file('src/app.ts');
  const run = (text) => transform({ file, text, options: { root: p.dir } });
  const fails = (text, re) => assert.throws(() => run(text), (e) => e instanceof TransformError && re.test(e.message), text);
  fails('const x = 1;\nimport a from "../images/missing.png";\n', new RegExp(`^${file.replace(/[.\\]/g, '\\$&')}:2:15: cannot find the asset`));
  p.put('images/broken.png', 'not a png');
  fails('import a from "../images/broken.png";\n', /:1:15: broken\.png is not a PNG, JPEG, WebP or GIF image/);
  p.put('fonts/bad.ttf', 'nope');
  fails('import a from "../fonts/bad.ttf";\n', /bad\.ttf is not a TrueType/);
  p.put('art/bad.svg', 'hello');
  fails('import a from "../art/bad.svg";\n', /bad\.svg is not an SVG document/);
  fails('import a, { b } from "../images/hero.png";\n', /:1:1: an asset import takes one default import/);
  fails('import * as a from "../images/hero.png";\n', /an asset import takes one default import/);
  fails('import type a from "../images/hero.png";\n', /an asset import takes one default import/);
  fails('import a from "no-such-pkg/a.png";\n', /cannot resolve the asset "no-such-pkg\/a\.png"/);
  p.put('images/hero@2x.png.d/x', '');
  p.put('images/bad@2x.png', 'not a png');
  p.put('images/bad.png', png(1, 1));
  fails('import a from "../images/bad.png";\n', /the variant bad@2x\.png of bad\.png is not a PNG/);
  // a case-insensitive file system finds Hero.png, the pack would not
  const insensitive = fs.existsSync(p.file('images/HERO.png'));
  if (insensitive) fails('import a from "../images/Hero.png";\n', /'Hero\.png' is 'hero\.png' on disk: asset paths are case-sensitive/);
  // outside the app: a file of another package (here the repository's own package.json above out/) goes under /~/<name>/
  const repoName = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).name;
  assert.equal(locatorOf(path.join(TMP, 'loose', 'x.png'), p.dir), `/~/${repoName}/out/lapis-compiler-assets/loose/x.png`);
  // an unnamed package
  p.put('node_modules/anon/package.json', '{}');
  p.put('node_modules/anon/a.png', png(1, 1));
  assert.throws(() => locatorOf(p.file('node_modules/anon/a.png'), p.dir), (e) => e instanceof AssetError && /has no "name"/.test(e.message));
  // a variant with an unexpected size is a warning, not an error
  p.put('images/odd.png', png(4, 4));
  p.put('images/odd@2x.png', png(5, 5));
  const r = run('import a from "../images/odd.png";\n');
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].code, 'asset-variant-size');
  assert.match(r.warnings[0].message, /odd@2x\.png is 5×5, expected about 8×8/);
});

test('asset URL imports are deterministic, deduplicated and reject collisions', () => {
  const p = project('dedup');
  const input = transform({ file: p.file('src/app.tsx'), text: SOURCE, options: { root: p.dir } });
  const ctx = createContext();
  ctx.add(input.collections);
  const before = ctx.webModule();
  const hero = input.collections.find(c => c.kind === 'asset' && c.asset.path === '/images/hero.png');
  ctx.add([hero]);
  assert.equal(ctx.webModule(), before);
  assert.throws(() => ctx.add([{ ...hero, asset: { ...hero.asset, source: '/other/hero.png' } }]), /same locator/);
  assert.throws(() => ctx.add([{ ...hero, asset: { ...hero.asset, path: '/other.png' } }]), /hash collision/);
});

test('package exposes the Web ESM transform and Vite plugin without a native packager', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.lith.plugin, undefined);
  assert.equal(pkg.exports['./plugin'], undefined);
  for (const key of ['.', './vite', './lith-macro']) {
    assert.ok(fs.existsSync(new URL('../' + pkg.exports[key].default, import.meta.url)), key);
  }
});

test('Vite: a file importing an asset is expanded even without mentioning lapis; the exported value is a ?url import', async () => {
  const p = project('vite');
  const entry = p.put('src/main.ts', 'import hero from "../images/hero.png";\nexport const h = hero;\n');
  const plug = lapis({ include: [path.join(p.dir, 'src')], theme: false });
  plug.configResolved({ root: p.dir, command: 'build' });
  plug.buildStart.call({ addWatchFile() {} });
  const out = plug.transform.call({ warn() {}, error(m) { throw new Error(m); }, addWatchFile() {} }, fs.readFileSync(entry, 'utf8'), entry);
  assert.equal(out.code.split('\n')[0], `import { ${assetConstName('/images/hero.png')} as hero } from "virtual:lapisui/styles";`);
  const mod = plug.load('\0virtual:lapisui/styles');
  assert.ok(mod.includes(`from ${JSON.stringify(p.file('images/hero.png') + '?url')};`));
  assert.ok(mod.includes(`export const ${assetConstName('/images/hero.png')} = __lapis_asset0;`));
});

test('Vite: its own import suffixes are left alone, and a deleted source drops its asset imports', () => {
  const p = project('vite-delete');
  const entry = p.put('src/main.ts', 'import hero from "../images/hero.png";\nexport const h = hero;\n');
  const plug = lapis({ include: [path.join(p.dir, 'src')], theme: false });
  plug.configResolved({ root: p.dir, command: 'serve' });
  const hook = { warn() {}, error(m) { throw new Error(m); }, addWatchFile() {} };
  plug.buildStart.call(hook);
  for (const query of ['raw', 'url', 'init'])
    assert.equal(plug.transform.call(hook, `import x from "../art/logo.svg?${query}";\nexport const v = <x/>;\n`, path.join(p.dir, 'src/q.tsx')).code.includes(`"../art/logo.svg?${query}"`), true, query);
  assert.match(plug.load('\0virtual:lapisui/styles'), /hero\.png/);
  fs.rmSync(entry);
  plug.watchChange.call(hook, entry, { event: 'delete' });
  assert.doesNotMatch(plug.load('\0virtual:lapisui/styles'), /hero\.png/);
});

test('the macro resolver reads exports patterns and condition sugar, and a missing target is just unresolved', () => {
  const p = project('resolve');
  p.put('node_modules/pat/package.json', JSON.stringify({ name: 'pat', exports: { './*': './src/*', './deep/*.js': './lib/*.ts', './gone': './nowhere.js' } }));
  p.put('node_modules/sugar/package.json', JSON.stringify({ name: 'sugar', exports: { import: './x.js' } }));
  const files = ['node_modules/pat/src/a.ts', 'node_modules/pat/lib/b.ts', 'node_modules/sugar/x.js'].map(rel => fs.realpathSync(p.put(rel, '')));
  const resolve = createResolver(['import']);
  assert.deepEqual(['pat/a', 'pat/deep/b.js', 'sugar', 'pat/gone'].map(spec => resolve(spec, p.file('src/app.ts'))), [...files, undefined]);
});

test('describeAsset reads font metadata (A3) but not svg details (A5)', () => {
  const p = project('describe');
  const font = describeAsset(p.file('fonts/Inter.ttf'), 'font', p.dir);
  assert.deepEqual(Object.keys(font).sort(), ['faces', 'format', 'hash', 'kind', 'path', 'size', 'source']);
  assert.deepEqual(font.faces, [{ index: 0, family: 'Inter', subfamily: 'Regular', weight: 400, weightMax: 400, style: 'normal', stretch: 100, stretchMax: 100 }]);
  const svg = describeAsset(p.file('art/logo.svg'), 'svg', p.dir);
  assert.equal(svg.path, '/art/logo.svg');
  assert.throws(() => describeAsset(p.file('images'), 'image', p.dir), /is not a file/);
});

test('Vite: licenses.txt lists the packages in the chunks and what lapis has of others, with a warning for one without a text and for a font nobody declares', () => {
  const p = project('licenses');
  p.put('node_modules/dep/package.json', '{"name":"dep","version":"1.0.0"}');
  p.put('node_modules/dep/LICENSE', 'Copyright dep');
  p.put('node_modules/bare/package.json', '{"name":"bare","version":"2.0.0"}');
  p.put('node_modules/dropped/package.json', '{"name":"dropped","version":"3.0.0"}');
  const session = fileURLToPath(new URL('../../lapis/src/host/native/session.ts', import.meta.url));
  const emitted = [], warned = [];
  const plugin = lapis({ theme: false });
  plugin.configResolved({ root: p.dir, command: 'build' });
  plugin.generateBundle.call({ warn: m => warned.push(m), emitFile: f => emitted.push(f) }, {}, {
    'a.js': { modules: { [p.file('node_modules/dep/index.js') + '?v=1']: { renderedLength: 9 }, [p.file('node_modules/bare/index.js')]: { renderedLength: 9 },
      [p.file('node_modules/dropped/index.js')]: { renderedLength: 0 }, '\0virtual:x': { renderedLength: 1 }, [session]: { renderedLength: 9, renderedExports: ['registerIcons'] } } },
    'a.css': {}, 'mono.ttf': { originalFileNames: ['fonts/Mono.ttf'] }, 'logo.png': { originalFileNames: ['logo.png'] },
  });
  assert.deepEqual(emitted.map(f => [f.type, f.fileName]), [['asset', 'licenses.txt']]);
  assert.deepEqual(emitted[0].source.match(/^==== .*/gm), ['==== dep 1.0.0', '==== Lucide 1.48.0', '==== Tailwind CSS (colors, scales and keyframes) 3.4.17']);
  assert.equal(warned.length, 2);
  assert.match(warned[0], /bare 2\.0\.0/);
  assert.match(warned[1], /no license is declared for the bundled file .*\/fonts\/Mono\.ttf/);
});

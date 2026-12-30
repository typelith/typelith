#!/usr/bin/env node
// Build check of the Vite host: builds a Lapis program into a Web bundle with vite build and the lapis-compiler/vite plugin,
// checking that JSX was expanded before Oxc, the collection emitted a CSS file and class table, and the macro output is byte-identical to the Node host.
// vite is not a repository dependency: LAPIS_VITE points at an installed vite package directory (with package.json). Without it, reports "not run" and exits 2 (not a pass).
//   LAPIS_VITE=/path/to/node_modules/vite node packages/lapis-compiler/test/vite-build.mjs [tests/lapis/fixtures/vite/states.tsx]
import { mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync, symlinkSync, existsSync } from 'node:fs';
import { join, resolve, relative, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import lapis from '../dist/lapis-compiler/src/vite.js';
import { transform, COLLECTIONS } from '../dist/lapis-compiler/src/transform.js';

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const viteDir = process.env.LAPIS_VITE;
if (!viteDir || !existsSync(join(viteDir, 'package.json'))) {
  console.error('vite-build: NOT RUN — set LAPIS_VITE to an installed vite package directory (vite is not a repository dependency)');
  process.exit(2);
}
const vitePkg = JSON.parse(readFileSync(join(viteDir, 'package.json'), 'utf8'));
const { build } = await import(pathToFileURL(join(viteDir, vitePkg.exports?.['.']?.import?.default ?? vitePkg.exports?.['.']?.import ?? 'dist/node/index.js')).href);

const source = resolve(ROOT, process.argv[2] ?? 'tests/lapis/fixtures/vite/states.tsx');
const app = join(ROOT, 'out', 'lapis-vite', relative(ROOT, source).replace(/[\\/]/g, '_').replace(/\.tsx?$/, ''));
rmSync(app, { recursive: true, force: true });
mkdirSync(join(app, 'node_modules', '@lapisui'), { recursive: true });
symlinkSync(join(ROOT, 'packages', 'lapis'), join(app, 'node_modules', '@lapisui/core'), 'dir');
// the program is copied into the app directory, so that lapis resolves from the app's node_modules
const example = join(app, 'src', relative(ROOT, source));
mkdirSync(dirname(example), { recursive: true });
writeFileSync(example, readFileSync(source, 'utf8'));
writeFileSync(join(app, 'main.ts'), `import ${JSON.stringify(COLLECTIONS)};\nimport ${JSON.stringify('./' + relative(app, example).replaceAll('\\', '/'))};\n`);
writeFileSync(join(app, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n');

// macro output: the plugin's transform hook and a direct transform call (Node host) are byte-identical
const plugin = lapis({ include: [example] });
let seen;
const spy = { ...plugin, transform(code, id) { const r = plugin.transform.call(this, code, id); if (id === example) seen = r; return r; } };

const t0 = performance.now();
const out = await build({
  root: app, logLevel: 'warn', configFile: false,
  plugins: [spy],
  resolve: { preserveSymlinks: false },
  server: { fs: { allow: [ROOT] } },
  // These are native host programs: the host module lith:native:lapis (Rust) stays external; only bundling and the macro / collection pipeline are checked, not run in a browser
  build: { outDir: join(app, 'dist'), emptyOutDir: true, minify: false, sourcemap: true, rolldownOptions: { external: [/^lith:native:/, /^app:/, /^node:/] } },
});
const ms = performance.now() - t0;
const files = readdirSync(join(app, 'dist', 'assets'));
const css = files.filter((f) => f.endsWith('.css'));
const js = files.filter((f) => f.endsWith('.js'));
assert.ok(css.length === 1, 'one CSS file from virtual:lapisui/styles.css: ' + files.join(', '));
const cssText = readFileSync(join(app, 'dist', 'assets', css[0]), 'utf8');
assert.match(cssText, /\.l[0-9a-z]+\{/, 'atomic classes in the CSS file');
const jsText = js.map((f) => readFileSync(join(app, 'dist', 'assets', f), 'utf8')).join('\n');
assert.match(jsText, /registerWebClasses\(/, 'the class table registered from the collections module');
assert.doesNotMatch(jsText, /<View\b/, 'no JSX left');
assert.ok(seen, 'the plugin transformed the example');
const direct = transform({ file: example, text: readFileSync(example, 'utf8'), options: { collections: COLLECTIONS } });
assert.equal(seen.code, direct.code, 'Vite and Node hosts: byte-identical macro output');
assert.deepEqual(seen.map, direct.map);
console.log(`vite-build: ${relative(ROOT, source)} → ${relative(ROOT, join(app, 'dist'))} in ${ms.toFixed(0)} ms (vite ${vitePkg.version}); ${js.length} JS, CSS ${css[0]} ${cssText.length} B; macro output identical to the Node host`);
void out;

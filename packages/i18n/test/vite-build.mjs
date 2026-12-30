#!/usr/bin/env node
// Build check of the Vite host: @typelith/i18n/vite + @lapisui/compiler/vite `vite build` the programs of tests/lapis/traces/i18n into one ES module bundle,
// which runs on Node and must print the .expected files byte for byte; macro output must equal transformI18n outside Vite.
// vite is not a dependency of the repository: LAPIS_VITE points to an installed vite package directory (with package.json). Without it the script reports "not run" and exits 2 (not a pass).
//   LAPIS_VITE=/path/to/node_modules/vite node packages/i18n/test/vite-build.mjs [tests/lapis/traces/i18n/forms.tsx …]
import { mkdirSync, rmSync, writeFileSync, readFileSync, symlinkSync, existsSync, cpSync } from 'node:fs';
import { join, resolve, relative, basename } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import i18n, { CATALOG } from '../compiler/vite.mjs';
import lapis from '../../lapis-compiler/dist/lapis-compiler/src/vite.js';
import { readConfig } from '../compiler/config.mjs';
import { transformI18n } from '../compiler/transform.mjs';

const ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const viteDir = process.env.LAPIS_VITE;
if (!viteDir || !existsSync(join(viteDir, 'package.json'))) {
  console.error('i18n vite-build: NOT RUN — set LAPIS_VITE to an installed vite package directory (vite is not a repository dependency)');
  process.exit(2);
}
const vitePkg = JSON.parse(readFileSync(join(viteDir, 'package.json'), 'utf8'));
const { build } = await import(pathToFileURL(join(viteDir, vitePkg.exports?.['.']?.import?.default ?? vitePkg.exports?.['.']?.import ?? 'dist/node/index.js')).href);

const SUITE = join(ROOT, 'tests', 'lapis', 'traces', 'i18n');
const sources = (process.argv.length > 2 ? process.argv.slice(2) : ['forms.tsx', 'order.tsx'].map((f) => join(SUITE, f))).map((s) => resolve(ROOT, s));
let failed = 0;
for (const source of sources) {
  const name = basename(source).replace(/\.tsx?$/, '');
  const app = join(ROOT, 'out', 'lith-i18n-vite', name);
  rmSync(app, { recursive: true, force: true });
  mkdirSync(join(app, 'node_modules', '@typelith'), { recursive: true });
  mkdirSync(join(app, 'node_modules', '@lapisui'), { recursive: true });
  symlinkSync(join(ROOT, 'packages', 'lapis'), join(app, 'node_modules', '@lapisui/core'), 'dir');
  symlinkSync(join(ROOT, 'packages', 'i18n'), join(app, 'node_modules', '@typelith', 'i18n'), 'dir');
  // Copy programs and catalogs into the app directory, with the configuration of the suite's package.json
  cpSync(join(SUITE, 'locales'), join(app, 'locales'), { recursive: true });
  const suitePkg = JSON.parse(readFileSync(join(SUITE, 'package.json'), 'utf8'));
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'i18n-vite-' + name, private: true, type: 'module', lith: suitePkg.lith }, null, 2));
  const entry = join(app, basename(source));
  writeFileSync(entry, readFileSync(source, 'utf8'));

  const plugin = i18n({ include: [entry] });
  let seen;
  const spy = { ...plugin, transform(code, id) { const r = plugin.transform.call(this, code, id); if (id === entry) seen = r; return r; } };
  const t0 = performance.now();
  await build({
    root: app,
    configFile: false,
    logLevel: 'warn',
    plugins: [spy, lapis({ include: [entry] })],
    resolve: { preserveSymlinks: true },
    ssr: { noExternal: true },
    build: { ssr: entry, outDir: join(app, 'dist'), emptyOutDir: true, minify: false, rollupOptions: { output: { format: 'es', entryFileNames: 'main.mjs' } } },
  });
  const ms = performance.now() - t0;
  // Macro output: the plugin and transformI18n are byte-identical (the collection module import path is the virtual module)
  const config = readConfig(join(app, 'package.json'));
  assert.equal(seen?.code, transformI18n({ file: entry, text: readFileSync(entry, 'utf8'), collections: CATALOG }, config).code);
  const run = spawnSync(process.execPath, [join(app, 'dist', 'main.mjs')], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C.UTF-8' } });
  const expected = readFileSync(source.replace(/\.tsx?$/, '.expected'), 'utf8');
  if (run.status !== 0 || run.stdout !== expected) {
    failed++;
    console.error(`FAIL ${name}: exit ${run.status}\n${run.stderr}\n--- expected\n${expected}\n--- actual\n${run.stdout}`);
  } else console.log(`PASS ${name}: vite ${vitePkg.version} build in ${ms.toFixed(0)} ms; output identical to ${relative(ROOT, source.replace(/\.tsx?$/, '.expected'))}`);
}
// Web bundle: the browser entry (Lapis web rendering + i18n) with a plain vite build; checks that the macro expanded before Oxc and that all three locales are in the bundle
{
  const app = join(ROOT, 'out', 'lith-i18n-vite', 'web');
  rmSync(app, { recursive: true, force: true });
  mkdirSync(join(app, 'node_modules', '@typelith'), { recursive: true });
  mkdirSync(join(app, 'node_modules', '@lapisui'), { recursive: true });
  symlinkSync(join(ROOT, 'packages', 'lapis'), join(app, 'node_modules', '@lapisui/core'), 'dir');
  symlinkSync(join(ROOT, 'packages', 'i18n'), join(app, 'node_modules', '@typelith', 'i18n'), 'dir');
  cpSync(join(SUITE, 'locales'), join(app, 'locales'), { recursive: true });
  const suitePkg = JSON.parse(readFileSync(join(SUITE, 'package.json'), 'utf8'));
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'i18n-vite-web', private: true, type: 'module', lith: suitePkg.lith }, null, 2));
  const entry = join(app, 'main.tsx');
  writeFileSync(entry, [
    'import { render, View, Text } from "@lapisui/core";',
    'import "virtual:lapisui/styles";',
    'import { t, plural } from "@typelith/i18n/macro";',
    'import { i18n } from "@typelith/i18n";',
    'function App(props: { n: number }) {',
    '  return <View class="flex flex-col"><Text>{t({ message: "Open", context: "verb" })}</Text><Text>{t`${plural(props.n, { one: "# file", other: "# files" })}`}</Text></View>;',
    '}',
    'await i18n.setLocale(i18n.negotiate(navigator.languages));',
    'render(() => <App n={2}/>, document.getElementById("app")!);',
    '',
  ].join('\n'));
  writeFileSync(join(app, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="app"></div><script type="module" src="./main.tsx"></script></body></html>\n');
  const t0 = performance.now();
  const out = await build({ root: app, configFile: false, logLevel: 'warn', plugins: [i18n(), lapis()], resolve: { preserveSymlinks: true }, build: { outDir: join(app, 'dist'), emptyOutDir: true, minify: false, target: 'esnext' } });
  const ms = performance.now() - t0;
  const js = (Array.isArray(out) ? out[0] : out).output.filter((o) => o.type === 'chunk').map((o) => o.code).join('\n');
  const missing = ['"打开"', '"Открыть"', '"Open"', '" файла"', '@typelith/i18n/macro'].filter((s, i) => (i < 4) !== js.includes(s));
  if (missing.length) {
    failed++;
    console.error(`FAIL web: bundle check failed for ${missing.join(', ')}`);
  } else console.log(`PASS web: vite ${vitePkg.version} build in ${ms.toFixed(0)} ms; ${js.length} B JS with the en / zh-Hans / ru catalogs, no macro import left`);
}
process.exit(failed ? 1 : 0);

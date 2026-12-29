// @typelith/i18n/vite (compiler/vite.mjs): plugin hooks are called in Vite's order (no dependency on vite). Macro output is byte-identical to transformI18n,
// the virtual catalog module is the same generated code as the collection module (catalogModule); dense ids do not depend on transform order; a changed catalog reloads the page in dev and fails a build.
// The real vite build is test/vite-build.mjs (needs LAPIS_VITE).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import i18n, { CATALOG } from '../compiler/vite.mjs';
import { readConfig } from '../compiler/config.mjs';
import { transformI18n } from '../compiler/transform.mjs';
import { catalogModule } from '../compiler/index.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function app(name) {
  const dir = join(ROOT, 'out', 'lith-i18n-vite-test', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'src', 'locales'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, private: true, lith: { locales: ['en', 'zh-Hans'], sourceLocale: 'en', i18n: { catalogs: 'src/locales/{locale}.po', missing: 'source' } } }));
  writeFileSync(join(dir, 'src', 'locales', 'zh-Hans.po'), 'msgid ""\nmsgstr ""\n\nmsgid "Hello {name}"\nmsgstr "你好，{name}"\n\nmsgid "Bye"\nmsgstr "再见"\n');
  writeFileSync(join(dir, 'src', 'a.ts'), 'import { t } from "@typelith/i18n/macro";\nexport function a(name: string): string { return t`Hello ${name}`; }\n');
  writeFileSync(join(dir, 'src', 'b.ts'), 'import { t } from "@typelith/i18n/macro";\nexport function b(): string { return t`Bye`; }\n');
  writeFileSync(join(dir, 'src', 'plain.ts'), 'export const x = 1;\n');
  return dir;
}

/** Plugin + a context that records this.error / warn / addWatchFile */
function start(dir, { command = 'build', server } = {}) {
  const p = i18n();
  const ctx = { errors: [], warnings: [], watched: new Set(), error(m) { this.errors.push(m); throw new Error(m); }, warn(m) { this.warnings.push(m); }, addWatchFile(f) { this.watched.add(f); } };
  p.configResolved({ root: dir, command });
  if (server) p.configureServer(server);
  p.buildStart.call(ctx);
  return { p, ctx };
}

test('vite: same macro output as the Node host; the catalog module is catalogModule over all files in path order', () => {
  const dir = app('basic');
  const { p, ctx } = start(dir);
  const config = readConfig(join(dir, 'package.json'));
  const files = ['a.ts', 'b.ts'].map((f) => join(dir, 'src', f));
  // b is transformed first: ids still follow path order
  const outs = [...files].reverse().map((f) => [f, p.transform.call(ctx, readFileSync(f, 'utf8'), f)]);
  for (const [f, out] of outs) {
    const node = transformI18n({ file: f, text: readFileSync(f, 'utf8'), collections: CATALOG }, config);
    assert.equal(out.code, node.code);
  }
  assert.equal(p.transform.call(ctx, 'export const x = 1;\n', join(dir, 'src', 'plain.ts')), null);
  const resolved = p.resolveId(CATALOG);
  assert.match(resolved, /\.ts$/);
  const code = p.load.call(ctx, resolved);
  const expected = catalogModule(files.map((f) => ({ collections: transformI18n({ file: f, text: readFileSync(f, 'utf8'), collections: CATALOG }, config).collections })), config);
  assert.equal(code, expected);
  assert.match(code, /"你好，"/);
  assert.ok(ctx.watched.has(join(dir, 'src', 'locales', 'zh-Hans.po')));
  assert.deepEqual(ctx.errors, []);
});

test('vite: macro errors become this.error with the source position', () => {
  const dir = app('errors');
  const { p, ctx } = start(dir);
  const f = join(dir, 'src', 'c.ts');
  assert.throws(() => p.transform.call(ctx, 'import { t } from "@typelith/i18n/macro";\nconst x = t`top`;\n', f));
  assert.match(ctx.errors[0], /c\.ts:2:11: I18N006: /);
});

test('vite: a new message after the catalog was emitted — dev reloads, build fails', () => {
  const dir = app('late');
  const f = join(dir, 'src', 'later.ts');
  const text = 'import { t } from "@typelith/i18n/macro";\nexport function c(): string { return t`New`; }\n';
  // Build
  const b = start(dir);
  b.p.load.call(b.ctx, b.p.resolveId(CATALOG));
  assert.throws(() => b.p.transform.call(b.ctx, text, f));
  assert.match(b.ctx.errors[0], /changes the message catalog after virtual:lith\/i18n was emitted/);
  // Development
  const sent = [];
  const invalidated = [];
  const server = { moduleGraph: { getModuleById: (id) => ({ id }), invalidateModule: (m) => invalidated.push(m.id) }, ws: { send: (m) => sent.push(m) } };
  const d = start(dir, { command: 'serve', server });
  const resolved = d.p.resolveId(CATALOG);
  const before = d.p.load.call(d.ctx, resolved);
  d.p.transform.call(d.ctx, text, f);
  assert.deepEqual(invalidated, [resolved]);
  assert.deepEqual(sent, [{ type: 'full-reload' }]);
  assert.notEqual(d.p.load.call(d.ctx, resolved), before);
});

test('vite: a file that failed on its first transform recovers when only its catalog is mended', () => {
  const dir = app('mended');
  const po = join(dir, 'src', 'locales', 'zh-Hans.po');
  const lith = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  lith.lith.i18n.missing = 'error';
  writeFileSync(join(dir, 'package.json'), JSON.stringify(lith));
  const f = join(dir, 'src', 'late.ts');
  const text = 'import { t } from "@typelith/i18n/macro";\nexport function c(): string { return t`Late`; }\n';
  const server = { moduleGraph: { getModuleById: (id) => ({ id }), invalidateModule() {} }, ws: { send() {} } };
  const { p, ctx } = start(dir, { command: 'serve', server });
  assert.throws(() => p.transform.call(ctx, text, f), /I18N002/);
  assert.ok(ctx.watched.has(po));
  writeFileSync(po, readFileSync(po, 'utf8') + '\nmsgid "Late"\nmsgstr "晚"\n');
  utimesSync(po, new Date(), new Date(Date.now() + 5000));
  p.handleHotUpdate.call(ctx, { file: po });
  assert.ok(p.transform.call(ctx, text, f).code);
  assert.match(p.load.call(ctx, p.resolveId(CATALOG)), /晚/);
});

test('vite: a catalog that exists and cannot be read stops the build, whatever lith.i18n.missing says', () => {
  const dir = app('unreadable'); // missing: "source"
  const po = join(dir, 'src', 'locales', 'zh-Hans.po');
  rmSync(po);
  const f = join(dir, 'src', 'a.ts');
  const { p, ctx } = start(dir);
  assert.ok(p.transform.call(ctx, readFileSync(f, 'utf8'), f)); // no catalog yet: the source text
  mkdirSync(po);
  const again = start(dir);
  assert.throws(() => again.p.transform.call(again.ctx, readFileSync(f, 'utf8'), f), /zh-Hans\.po.*EISDIR/);
});

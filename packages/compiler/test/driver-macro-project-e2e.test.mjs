// `lith build` of a real macro project gives every macro the project context (TirMacroContext.project: directory,
// build profile, locales) and lets it read project files (`project.readText`), which become inputs of the module whose
// expansion read them (recorded with that module's L2 HIR entry and validated on lookup): the second unchanged
// build hits every module, a changed file misses only the modules whose macros read it. Nothing is inlined into
// package.json by the test.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
// @requires-archives
import { runCli } from '../src/driver/cli.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';

// One cache for the file: std is compiled once per profile. The three programs share no module text.
const cacheDir = mkdtempSync(join(tmpdir(), 'lith-macro-project-cache-'));
after(() => rmSync(cacheDir, { recursive: true, force: true }));

test('lith build hands macros the project context and re-expands when a project file they read changes', async () => {
  const host = createNodeCliHost();
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-project-'));
  const root = tmp.path;
  const app = join(root, 'app');
  const pkg = join(app, 'node_modules', 'greet-macro');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: 'greet-macro',
    type: 'module',
    exports: { './api': './api.ts' },
  }));
  writeFileSync(join(pkg, 'api.ts'), 'export { greeting } from "./macro.js" with { type: "macro" };\n');
  writeFileSync(join(pkg, 'macro.ts'), `
import { defineMacro } from "@typelith/compiler/macro-sdk"; export const greeting = defineMacro<() => string>(expand); function expand(ctx: any): void {
  const text = ctx.project.readText(ctx.options.file) ?? "(none)";
  const strTy = ctx.typeTable.internString();
  if (text === "identity") {
    const d = ctx.declaration;
    ctx.editor.replaceSiteWith(ctx.editor.litStr(strTy, d ? "dev_anchor_" + d.moduleKey + "_" + d.name : "no_anchor"));
    return;
  }
  const value = text.trim() + "|" + (ctx.project.dev ? "dev" : "release") + "|" + ctx.project.locales.join(",");
  ctx.editor.replaceSiteWith(ctx.editor.litStr(strTy, value));
}
`);
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: 'greet-app',
    type: 'module',
    dependencies: { 'greet-macro': '0.0.0' },
    lith: { locales: ['en', 'fr'], macros: { 'greet-macro': { file: 'texts/greeting.txt' } } },
  }));
  mkdirSync(join(app, 'texts'));
  writeFileSync(join(app, 'texts', 'greeting.txt'), 'bonjour\n');
  writeFileSync(join(app, 'tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
  writeFileSync(join(app, 'main.ts'), 'import { greeting } from "greet-macro/api";\nconsole.log(greeting());\n');

  let err = '', verify = false;
  // LITH_TIMING=1 prints the front end's cache statistics ("frontend cache: tir a/n, hir b/n, compiled c")
  const cliHost = { ...host, stderr: (s) => { err += s; }, env: (k) => (k === 'LITH_TIMING' ? '1' : k === 'LITH_VERIFY' ? (verify ? 'cache' : undefined) : host.env(k)) };
  let cache;
  const build = async (out, extra = []) => {
    err = '';
    const code = await runCli(cliHost, ['build', '--project', join(app, 'tsconfig.json'), '-o', out, '--cache-dir', cacheDir, '--jobs', '2', ...extra]);
    assert.equal(code, 0, err);
    const m = [...err.matchAll(/frontend cache: tir (\d+)\/(\d+), hir (\d+)\/(\d+), compiled (\d+)/g)].at(-1);
    assert.ok(m !== undefined, err);
    cache = { total: Number(m[4]), hir: Number(m[3]), compiled: Number(m[5]) };
    const run = spawnSync(out, [], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  };

  assert.equal(await build(join(root, 'a1')), 'bonjour|dev|en,fr\n');
  // warm: same input, same output, and the second build already hits every module (the macro's read is recorded with
  // main.ts's entry, not folded into a program-wide hash that only the next build would know)
  assert.equal(await build(join(root, 'a2')), 'bonjour|dev|en,fr\n');
  assert.equal(cache.hir, cache.total, `second unchanged build: ${JSON.stringify(cache)}`);
  assert.equal(cache.compiled, 0);
  // the project file changes: the cached expansion must not be reused, and only main.ts (whose macro read it) re-expands
  writeFileSync(join(app, 'texts', 'greeting.txt'), 'salut\n');
  assert.equal(await build(join(root, 'a3')), 'salut|dev|en,fr\n');
  assert.deepEqual([cache.hir, cache.compiled], [cache.total - 1, 1], `after editing the input: ${JSON.stringify(cache)}`);
  // every content has its own entry, so going back to one seen before costs nothing, and VERIFY compares like with like
  writeFileSync(join(app, 'texts', 'greeting.txt'), 'bonjour\n');
  assert.equal(await build(join(root, 'a3b')), 'bonjour|dev|en,fr\n');
  assert.equal(cache.compiled, 0, `back to the first content: ${JSON.stringify(cache)}`);
  verify = true;
  for (const text of ['hallo', 'salut']) {
    writeFileSync(join(app, 'texts', 'greeting.txt'), text + '\n');
    assert.equal(await build(join(root, 'a3-' + text)), text + '|dev|en,fr\n');
  }
  verify = false;
  // the build profile is part of the context
  assert.equal(await build(join(root, 'a4'), ['--release']), 'salut|release|en,fr\n');
  const catalog = join(root, 'locales');
  mkdirSync(catalog);
  writeFileSync(join(catalog, 'greeting.txt'), 'hello');
  writeFileSync(join(app, 'package.json'), JSON.stringify({
    name: 'greet-app', type: 'module', dependencies: { 'greet-macro': '0.0.0' },
    lith: { locales: ['en', 'fr'], macros: { 'greet-macro': { file: '../locales/greeting.txt' } } },
  }));
  assert.equal(await build(join(root, 'a5')), 'hello|dev|en,fr\n');
  assert.equal(await build(join(root, 'a6')), 'hello|dev|en,fr\n');
  assert.equal(cache.compiled, 0);
  writeFileSync(join(catalog, 'greeting.txt'), 'hi');
  assert.equal(await build(join(root, 'a7')), 'hi|dev|en,fr\n');
  assert.equal(cache.compiled, 1);

  // Verify the actual IR on both sides. The macro checks the metadata
  // directly, without a second build-profile check that could mask a leak.
  writeFileSync(join(catalog, 'greeting.txt'), 'identity');
  writeFileSync(join(app, 'main.ts'), 'import { greeting } from "greet-macro/api"; const local = greeting(); console.log(local);');
  for (const mode of ['dev', 'release']) {
    const dir = join(root, 'ir-' + mode);
    err = '';
    assert.equal(await runCli(cliHost, ['build', '--project', join(app, 'tsconfig.json'),
      '--' + mode, '--emit', 'll', '-o', dir, '--cache-dir', cacheDir, '--jobs', '2']), 0, err);
    const ir = readdirSync(dir, {recursive: true}).filter(f => f.endsWith('.ll'))
      .map(f => readFileSync(join(dir, f), 'utf8')).join('\n');
    assert.ok(ir.length > 0);
    assert.equal(ir.includes('dev_anchor_'), mode === 'dev');
    assert.equal(ir.includes('no_anchor'), mode === 'release');
  }
});

test('sibling catalog options survive path.resolve and use canonical project-relative inputs', async () => {
  const { logicalMacroOptions, macroInputPath, physicalMacroInput } = await import('../src/fe/macro-input.ts');
  const { resolve } = await import('node:path');
  for (const root of ['/first/app', '/second/app']) {
    const opts = logicalMacroOptions(root, { dir: '../locales', nested: ['./texts/../locales', 'fr'] });
    assert.deepEqual(opts.nested, ['/@app/locales', 'fr']);
    assert.equal(opts.dir, logicalMacroOptions(root, resolve(root, '../locales')));
    const input = macroInputPath(resolve('/@app', opts.dir, 'fr.json'));
    assert.equal(input, '@app/../locales/fr.json');
    assert.equal(physicalMacroInput(root, input), resolve(root, '../locales/fr.json'));
    assert.equal(macroInputPath(resolve('/@app', opts.nested[0], 'fr.json')), '@app/locales/fr.json');
  }
});

for (const mode of ['dev', 'release']) {
  test(`fix: a finalize macro's project.readAsset registers a linker-embedded asset (${mode})`, async () => {
    const host = createNodeCliHost();
    using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-asset-'));
    const root = tmp.path;
    const app = join(root, 'app');
    const pkg = join(app, 'node_modules', 'font-macro');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({
      name: 'font-macro', type: 'module', exports: { './api': './api.ts' },
    }));
    writeFileSync(join(pkg, 'api.ts'), 'export { touch } from "./macro.js" with { type: "macro" };\n');
    // The macro only reads the asset in finalize (the way Lapis registers theme fonts) and prints nothing: the proof is
    // in the linked image.
    writeFileSync(join(pkg, 'macro.ts'), `
import { defineMacro } from "@typelith/compiler/macro-sdk"; export const touch = defineMacro<() => string>(expand); function expand(ctx: any): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.typeTable.internString(), "ok"));
}
import { defineFinalize } from "@typelith/compiler/macro-sdk"; export const finalize = defineFinalize(finish); function finish(ctx: any): void {
  const asset = ctx.project.readAsset("data/blob.bin");
  if (asset === undefined) throw new Error("readAsset: data/blob.bin not found");
  if (!asset.uri.startsWith("asset://") || asset.bytes.length !== 21) throw new Error("readAsset: unexpected " + asset.uri + " " + asset.bytes.length);
}
`);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'font-app', type: 'module', dependencies: { 'font-macro': '0.0.0' } }));
    mkdirSync(join(app, 'data'));
    const sentinel = Buffer.from('D87-macro-asset-bytes'); // 21 bytes
    writeFileSync(join(app, 'data', 'blob.bin'), sentinel);
    writeFileSync(join(app, 'tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
    writeFileSync(join(app, 'main.ts'), 'import { touch } from "font-macro/api";\nconsole.log(touch());\n');
    let err = '';
    const out = join(root, 'out');
    const code = await runCli({ ...host, stderr: (s) => { err += s; } },
      ['build', '--project', join(app, 'tsconfig.json'), '--' + mode, '-o', out, '--cache-dir', cacheDir, '--jobs', '2']);
    assert.equal(code, 0, err);
    assert.equal(spawnSync(out, [], { encoding: 'utf8' }).stdout, 'ok\n');
    const image = readFileSync(out);
    // the table row is named by the id the macro was given: asset://<sha256 of the project-relative logical path>
    const id = createHash('sha256').update('@app/data/blob.bin', 'utf8').digest('hex');
    assert.ok(image.indexOf(Buffer.from(id)) >= 0, 'the asset table has a row for the macro-registered URI');
    if (mode === 'release') {
      const at = image.indexOf(sentinel);
      assert.ok(at >= 0, 'release embeds the bytes');
      assert.equal(at % 16, 0);
    } else {
      assert.equal(image.indexOf(sentinel), -1, 'dev reads the source file at run time');
      assert.ok(image.indexOf(Buffer.from(join(app, 'data', 'blob.bin'))) >= 0, 'dev embeds the source path');
    }
  });
}

// Macros name project files from the package directory, imports from the importing file. One physical file has one
// `asset://` URI either way, and a file a macro read is watched where it is, when the entry (or its tsconfig) is in a subdirectory.
function nestedProject(t, macro) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lith-macro-nested-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = join(root, 'app');
  const pkg = join(app, 'node_modules', 'nested-macro');
  for (const dir of [pkg, join(app, 'data'), join(app, 'src', 'data')]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({
    name: 'nested-macro', type: 'module', exports: { './api': './api.ts' },
  }));
  writeFileSync(join(pkg, 'api.ts'), 'export { touch } from "./macro.js" with { type: "macro" };\n');
  writeFileSync(join(pkg, 'macro.ts'), macro);
  writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'nested-app', type: 'module', dependencies: { 'nested-macro': '0.0.0' } }));
  return { root, app };
}

for (const mode of ['dev', 'release']) for (const project of [false, true]) {
  test(`an asset a macro registers never replaces the one a nested ${project ? 'project' : 'entry'} imports (${mode})`, async t => {
    const host = createNodeCliHost();
    const { root, app } = nestedProject(t, `
import { defineMacro } from "@typelith/compiler/macro-sdk"; export const touch = defineMacro<() => string>(expand); function expand(ctx: any): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.typeTable.internString(), "touched"));
}
import { defineFinalize } from "@typelith/compiler/macro-sdk"; export const finalize = defineFinalize(finish); function finish(ctx: any): void {
  for (const path of ["data/blob.bin", "src/data/same.bin"]) if (ctx.project.readAsset(path) === undefined) throw new Error(path);
}
`);
    writeFileSync(join(app, 'data', 'blob.bin'), 'the package root file');
    writeFileSync(join(app, 'src', 'data', 'blob.bin'), 'the imported file');
    writeFileSync(join(app, 'src', 'data', 'same.bin'), 'read both ways');
    const entry = join(app, 'src', 'main.ts');
    const tsconfig = join(app, 'src', 'tsconfig.json');
    writeFileSync(tsconfig, JSON.stringify({ extends: host.baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
    writeFileSync(entry, `import { touch } from "nested-macro/api";
import blob from "./data/blob.bin";
import same from "./data/same.bin";
console.log(touch(), await (await fetch(blob)).text(), await (await fetch(same)).text());
`);
    for (const round of ['cold', 'warm']) {
      const out = join(root, round);
      let err = '';
      const code = await runCli({ ...host, stderr: s => { err += s; } },
        ['build', ...(project ? ['--project', tsconfig] : [entry]), '--' + mode, '-o', out, '--cache-dir', cacheDir, '--jobs', '2']);
      assert.equal(code, 0, err);
      assert.equal(spawnSync(out, [], { encoding: 'utf8' }).stdout, 'touched the imported file read both ways\n', round);
      const id = path => Buffer.from(createHash('sha256').update('@app/' + path).digest('hex'));
      const image = readFileSync(out);
      const rows = path => { let n = 0; for (let at = image.indexOf(id(path)); at >= 0; at = image.indexOf(id(path), at + 1)) n++; return n; };
      assert.ok(rows('src/data/same.bin') > 0, 'the import and the macro name the file from the package');
      assert.equal(rows('data/same.bin'), 0, 'one physical file has one URI');
    }
  });
}

test('a package.json that comes nearer to the entry, or goes, moves the names of resources with it (warm cache)', async t => {
  const host = createNodeCliHost();
  const { root, app } = nestedProject(t, `
import { defineMacro } from "@typelith/compiler/macro-sdk"; export const touch = defineMacro<() => string>(expand); function expand(ctx: any): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.typeTable.internString(), ctx.project.readText("data/text.txt")));
}
import { defineFinalize } from "@typelith/compiler/macro-sdk"; export const finalize = defineFinalize(finish); function finish(ctx: any): void { ctx.project.readAsset("data/blob.bin"); }
`);
  for (const [dir, name] of [[app, 'outer'], [join(app, 'src'), 'inner']]) {
    writeFileSync(join(dir, 'data', 'text.txt'), name);
    writeFileSync(join(dir, 'data', 'blob.bin'), name + ' blob');
  }
  const entry = join(app, 'src', 'main.ts');
  writeFileSync(entry, 'import { touch } from "nested-macro/api";\nimport blob from "./data/blob.bin";\nconsole.log(touch(), await (await fetch(blob)).text());\n');
  const manifest = join(app, 'src', 'package.json');
  const id = path => Buffer.from(createHash('sha256').update('@app/' + path).digest('hex'));
  for (const [i, nearer] of [false, true, false, true].entries()) {
    if (nearer) writeFileSync(manifest, readFileSync(join(app, 'package.json')));
    else rmSync(manifest, { force: true });
    const out = join(root, 'moved-' + i);
    let err = '';
    assert.equal(await runCli({ ...host, stderr: s => { err += s; } }, ['build', entry, '-o', out, '--cache-dir', cacheDir, '--jobs', '2']), 0, err);
    assert.equal(spawnSync(out, [], { encoding: 'utf8' }).stdout, (nearer ? 'inner' : 'outer') + ' inner blob\n', 'round ' + i);
    const image = readFileSync(out);
    assert.ok(image.includes(id('data/blob.bin')));
    assert.equal(image.includes(id('src/data/blob.bin')), !nearer, 'round ' + i);
  }
});

test('check --watch runs again when a file a macro read changes, with the entry in a subdirectory', async t => {
  const host = createNodeCliHost();
  const { app } = nestedProject(t, `
import { defineMacro } from "@typelith/compiler/macro-sdk"; export const touch = defineMacro<() => string>(expand); function expand(ctx: any): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.typeTable.internString(), ctx.project.readText("data/catalog.txt")));
}
import { defineFinalize } from "@typelith/compiler/macro-sdk"; export const finalize = defineFinalize(finish); function finish(): void {}
`);
  const catalog = join(app, 'data', 'catalog.txt');
  writeFileSync(catalog, 'one');
  const entry = join(app, 'src', 'main.ts');
  writeFileSync(entry, 'import { touch } from "nested-macro/api";\nconsole.log(touch());\n');
  const watched = [];
  let changes = 0, out = '', err = '';
  const watchSupport = { ...host.watchSupport, changes: dirs => {
    watched.push(...dirs);
    return {
      update: next => watched.push(...next), drain: () => [], close: () => {},
      [Symbol.asyncIterator]: () => ({ next: async () => changes++ === 0 ? { done: false, value: { path: catalog } } : { done: true, value: undefined } }),
    };
  } };
  const code = await runCli({ ...host, cwd: () => app, watchSupport, stdout: s => { out += s; }, stderr: s => { err += s; } },
    ['check', entry, '--watch', '--json', '--cache-dir', cacheDir, '--jobs', '2']);
  assert.equal(code, 0, err);
  assert.ok(watched.includes(join(app, 'data')), String(watched));
  assert.equal(out.trim().split('\n').length, 2, 'the change of the catalog starts a second round:\n' + out);
});

for (const mode of ['dev', 'release']) {
  test(`a macro that local modules re-export expands however it is reached (${mode})`, async () => {
    const host = createNodeCliHost();
    using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-reexport-'));
    const root = tmp.path;
    const pkg = join(root, 'node_modules', 'mark-pkg');
    mkdirSync(pkg, { recursive: true });
    const files = {
      'node_modules/mark-pkg/package.json': JSON.stringify({ name: 'mark-pkg', type: 'module', exports: { './api': './api.ts' } }),
      'node_modules/mark-pkg/api.ts': 'export { mark } from "./macro.js" with { type: "macro" };\n',
      'node_modules/mark-pkg/macro.ts': 'import { defineMacro } from "@typelith/compiler/macro-sdk"; export const mark = defineMacro<() => number>(expand); function expand(ctx: any): void { ctx.editor.replaceSiteWith(ctx.editor.litNum(ctx.typeTable.internNumber(), 42)); }\n',
      'package.json': JSON.stringify({ name: 'reexport-app', type: 'module', dependencies: { 'mark-pkg': '0.0.0' } }),
      'tsconfig.json': JSON.stringify({ extends: host.baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }),
      'named.ts': 'export { mark, mark as other } from "mark-pkg/api";\n',
      'star.ts': 'export * from "./named.js";\n',
      'by-namespace.ts': 'import * as M from "./named.js";\nexport const v = [M.mark(), M.other()].join();\n',
      'by-star.ts': 'import * as M from "./star.js";\nexport const v = M.mark();\n',
      'by-name.ts': 'import { other } from "./star.js";\nexport const v = other();\n',
      'main.ts': 'import { v as a } from "./by-namespace.js";\nimport { v as b } from "./by-star.js";\nimport { v as c } from "./by-name.js";\nconsole.log(a, b, c);\n',
    };
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
    const out = join(root, 'app.out');
    const run = async () => {
      let err = '';
      assert.equal(await runCli({ ...host, stderr: (s) => { err += s; } }, ['build', '--' + mode, '--project', join(root, 'tsconfig.json'), '--cache-dir', cacheDir, '--jobs', '2', '-o', out]), 0, err);
      return spawnSync(out, { encoding: 'utf8' }).stdout;
    };
    assert.equal(await run(), '42,42 42 42\n');
    // the module in the middle stops re-exporting the macro and starts again: the modules that call it are not edited
    writeFileSync(join(root, 'named.ts'), 'export function mark(): number { return 1; }\nexport { mark as other };\n');
    assert.equal(await run(), '1,1 1 1\n');
    writeFileSync(join(root, 'named.ts'), files['named.ts']);
    assert.equal(await run(), '42,42 42 42\n');
    // the other way round, from a cache that has seen only the plain function
    writeFileSync(join(root, 'named.ts'), 'export function mark(): number { return 2; }\nexport const other = (): number => 3;\n');
    assert.equal(await run(), '2,3 2 3\n');
    writeFileSync(join(root, 'named.ts'), 'export { mark } from "mark-pkg/api";\nexport const other = (): number => 3;\n');
    assert.equal(await run(), '42,3 42 3\n');
  });
}


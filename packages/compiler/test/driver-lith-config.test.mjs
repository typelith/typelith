// Project configuration (driver/project/lith-config.ts):
// - Single unified `package.json` `"lith"` parser (`driver/project/lith-config.ts`): `lib`, `locales`, `macro` & `macros`.
// - End-to-end `lith run` using `package.json` `"lith": { "lib": "..." }` WITHOUT CLI `--lib` (and CLI `--lib` overrides).
// - rejection of `storage` / `storageDecorators`.
// - `Toolchain.cpu/features` from `.a` manifest `runtime` row.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { programLocales } from '../src/driver/project/intl-data.ts';
import { discoverMacros, parseLithConfig, publishedFor, resolveProjectLibs, tooNewPackages } from '../src/driver/project/lith-config.ts';
import { checkArchiveSources, resolveToolchain, rustTriple } from '../src/driver/project/prefix.ts';
import { factoryArchive } from './support/factory-archive.mjs';
import { runLith } from './support/lith.mjs';
import { libLlvmNames } from '../src/driver/project/host-support.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';

function memFs(files) {
  const map = new Map(Object.entries(files));
  return {
    readFileUtf8: (p) => map.get(p),
    readFileBytes: (p) => { const text = map.get(p); return text === undefined ? undefined : new TextEncoder().encode(text); },
    fileExists: (p) => map.has(p),
    realpath: (p) => p,
  };
}

test('parseLithConfig validates lib, locales, the macro manifest, and rejects storage/storageDecorators', () => {
  const cfg = parseLithConfig('/app/package.json', {
    lith: {
      lib: './libs/custom.a',
      locales: ['en', 'zh-CN', 'en'],
      macro: {
        entry: './src/macro.ts',
        triggers: ['pkg:api.ts#sql'],
        imports: ['pkg:api.ts#jsx'],
        decorators: ['pkg:api.ts#tracked'],
        finalize: true,
      },
      macros: { 'my-macro': { debug: true } },
    },
  });
  assert.deepEqual(cfg.lib, ['./libs/custom.a']);
  assert.deepEqual(cfg.locales, ['en', 'zh-CN']);
  assert.equal(cfg.macro.entry, './src/macro.ts');
  assert.equal(cfg.macro.finalize, true);
  assert.deepEqual(cfg.macro.decorators, ['pkg:api.ts#tracked']);

  assert.throws(
    () => parseLithConfig('/app/package.json', { lith: { macro: { entry: './m.ts', storage: {} } } }),
    /storage\/storageDecorators is not supported/,
  );
  assert.throws(
    () => parseLithConfig('/app/package.json', { lith: { macro: { entry: './m.ts', storageDecorators: {} } } }),
    /storage\/storageDecorators is not supported/,
  );
  assert.throws(
    () => parseLithConfig('/app/package.json', { lith: { locales: [] } }),
    /BCP 47/,
  );
  // Legacy syntax-macro array format in "lith.macros" is physically retired and must throw.
  assert.throws(
    () => parseLithConfig('/app/package.json', { lith: { macros: ['./old-macro.mjs'] } }),
    /"lith\.macros" must be an object/,
  );
});

test('discoverMacros finds npm dependencies, devDependencies (root only), and validates options', () => {
  const fs = memFs({
    '/proj/package.json': JSON.stringify({
      name: 'app',
      dependencies: { 'dep-a': 'file:../dep-a' },
      devDependencies: { 'dev-macro': '^1.0.0' },
      lith: { macros: { 'dev-macro': { strict: true } } },
    }),
    '/proj/src/main.ts': 'export const x = 1;',
    '/dep-a/package.json': JSON.stringify({
      name: 'dep-a',
      lith: {},
      dependencies: { 'nested-macro': 'file:../nested-macro' },
      devDependencies: { 'ignored-dev': 'file:../ignored-dev' },
    }),
    '/nested-macro/package.json': JSON.stringify({
      name: 'nested-macro',
      lith: { macro: { entry: './entry.ts', triggers: ['nested-macro:api.ts#tag'], finalize: true } },
    }),
    '/nested-macro/entry.ts': 'export function macro() {}',
    '/ignored-dev/package.json': JSON.stringify({
      name: 'ignored-dev',
      lith: { macro: { entry: './entry.ts' } },
    }),
    '/ignored-dev/entry.ts': 'export function macro() {}',
    '/proj/node_modules/dev-macro/package.json': JSON.stringify({
      name: 'dev-macro',
      lith: { macro: { entry: './index.ts' } },
    }),
    '/proj/node_modules/dev-macro/index.ts': 'export function macro() {}',
  });
  const found = discoverMacros(fs, '/proj/src/main.ts');
  assert.deepEqual(found.map((m) => m.name), ['dev-macro', 'nested-macro']);
  assert.deepEqual(found[0].options, { strict: true });
  assert.equal(found[1].finalize, true);
  assert.deepEqual(found[1].triggers, ['nested-macro:api.ts#tag']);
});

test('file: archives use the installed macro even after the tarball is removed', () => {
  for (const archive of [true, false]) {
    const files = {
      '/proj/package.json': JSON.stringify({ dependencies: { '@example/compiler': 'file:./dist/compiler.tgz' } }),
      '/proj/main.ts': '',
      '/proj/node_modules/@example/compiler/package.json': JSON.stringify({
        name: '@example/compiler', lith: { macro: { entry: './macro.ts' } },
      }),
      '/proj/node_modules/@example/compiler/macro.ts': 'export function macro() {}',
    };
    if (archive) files['/proj/dist/compiler.tgz'] = 'packed';
    assert.deepEqual(discoverMacros(memFs(files), '/proj/main.ts').map(m => m.id), ['@example/compiler:macro.ts#macro']);
  }
});

test('unknown "lith" / "lith.macro" keys are errors in the project; dependencies keep other tools\' keys', () => {
  assert.throws(() => parseLithConfig('/app/package.json', { lith: { locale: ['en'] } }), /"lith" has unknown key "locale"/);
  assert.throws(
    () => parseLithConfig('/app/package.json', { lith: { macro: { entry: './m.ts', trigger: ['a:b.ts#c'] } } }),
    /"lith.macro" has unknown key "trigger"/,
  );
  assert.throws(
    () => parseLithConfig('/dep/package.json', { lith: { macro: { entry: './m.ts', finalise: true } } }, false),
    /"lith.macro" has unknown key "finalise"/,
  );
  assert.deepEqual(parseLithConfig('/dep/package.json', { lith: { plugin: './p.mjs' } }, false), {
    lib: undefined, editorTypes: undefined, locales: undefined, macro: undefined, macros: undefined, db: undefined, commands: undefined,
  });
  assert.deepEqual(parseLithConfig("/dep/package.json", { lith: { commands: { greet: "./cmd.ts" } } }, false)?.commands, { greet: "./cmd.ts" });
  assert.throws(() => parseLithConfig("/dep/package.json", { lith: { commands: { greet: 1 } } }, false), /"lith.commands" must map command names to module paths/);
  assert.equal(parseLithConfig("/app/package.json", { lith: { editorTypes: true } })?.editorTypes, true);
  assert.throws(() => parseLithConfig("/app/package.json", { lith: { editorTypes: ".lith/types.d.ts" } }), /"lith.editorTypes" must be a boolean/);
});

test('"lith.sourceLocale" and "lith.i18n" are read with their types checked', () => {
  const parse = (lith) => parseLithConfig('/p/package.json', { lith });
  parse({ locales: ['en', 'pl'], sourceLocale: 'en', i18n: { catalogs: 'po/{locale}.po', missing: 'source' } });
  assert.throws(() => parse({ locales: ['en'], sourceLocale: 'de' }), /"lith\.sourceLocale" must be/);
  assert.throws(() => parse({ sourceLocale: 1 }), /"lith\.sourceLocale" must be/);
  assert.throws(() => parse({ i18n: [] }), /"lith\.i18n" must be an object/);
  assert.throws(() => parse({ i18n: { catalog: 'po' } }), /"lith\.i18n" has unknown key "catalog"/);
  assert.throws(() => parse({ i18n: { catalogs: 'po' } }), /containing \{locale\}/);
  assert.throws(() => parse({ i18n: { missing: 'ignore' } }), /"lith\.i18n\.missing" must be/);
});

test('discoverMacros is transitive through dependencies without a "lith" field', () => {
  const fs = memFs({
    '/proj/package.json': JSON.stringify({ name: 'app', dependencies: { 'ui-kit': 'file:../ui-kit' } }),
    '/proj/src/main.ts': 'export const x = 1;',
    '/ui-kit/package.json': JSON.stringify({ name: 'ui-kit', dependencies: { 'kit-macro': 'file:../kit-macro' } }),
    '/kit-macro/package.json': JSON.stringify({ name: 'kit-macro', lith: { macro: { entry: './entry.ts' } } }),
    '/kit-macro/entry.ts': 'export function macro() {}',
  });
  assert.deepEqual(discoverMacros(fs, '/proj/src/main.ts').map((m) => m.name), ['kit-macro']);
});

test('programLocales consumes unified lith-config parser', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-locales-'));
  const dir = tmp.path;
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'loc', lith: { locales: ['fr', 'de', 'fr'] } }));
  const entry = join(dir, 'main.ts');
  writeFileSync(entry, 'export const a = 1;');
  const host = createNodeCliHost();
  assert.deepEqual(programLocales(host, entry), ['fr', 'de']);
});

test('lith.lib expands every ${triple} relative to its package and rejects other placeholders', () => {
  const triple = 'aarch64-apple-ios-sim';
  const archive = '/proj/native/' + triple + '/lib-' + triple + '.a';
  const resolveLib = lib => resolveProjectLibs(memFs({
    '/proj/package.json': JSON.stringify({ lith: { lib } }),
    '/proj/src/main.ts': '',
    [archive]: '',
  }), '/proj/src/main.ts', triple);
  assert.deepEqual(resolveLib('native/${triple}/lib-${triple}.a'), [archive]);
  assert.deepEqual(resolveLib(archive), [archive]);
  assert.deepEqual(resolveLib([archive, 'native/${triple}/lib-${triple}.a']), [archive, archive]);
  assert.deepEqual(resolveLib(undefined), []);
  assert.throws(() => resolveLib([archive, 'greeter']), /"lith\.lib" must be an explicit \.a archive path, got "greeter"/);
  assert.throws(() => resolveLib([archive, 3]), /"lith\.lib"/);
  assert.throws(() => resolveLib('native/${triple}/${arch}/../lib.a'), /"lith\.lib" unknown placeholder \$\{arch\}/);
});

test('check uses the Android Rust triple, without the LLVM API level, for lith.lib', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'lith-lib-target-'));
  const entry = join(dir.path, 'main.ts');
  writeFileSync(entry, '');
  writeFileSync(join(dir.path, 'package.json'), JSON.stringify({ lith: { lib: 'native/${triple}/libapp.a' } }));
  const { code, stderr } = await runLith(['check', entry, '--target', 'aarch64-linux-android', '--jobs', '1']);
  assert.equal(code, 1, stderr);
  assert.match(stderr, /resolved to .*\/native\/aarch64-linux-android\/libapp\.a, which does not exist/);
});

test('custom archive sources must match when both stamps exist, and a broken stamp names its file', () => {
  const files = new Map();
  const host = { platform: 'linux', arch: 'x64', join: (...parts) => parts.join('/'), readFileIfExists: path => files.get(path) };
  const check = () => checkArchiveSources(host, { prefix: '/tc' }, '/app.a');
  const lib = '/app.a.stamp.json', shards = '/tc/lib/lith/x86_64-unknown-linux-gnu/shards.stamp.json';
  const sources = 'a'.repeat(64);
  files.set(lib, Buffer.from(JSON.stringify({ sources, sha256: 'b'.repeat(64) })));
  check();
  files.set(shards, Buffer.from(JSON.stringify({ sources })));
  check();
  files.delete(lib);
  check();
  files.set(lib, Buffer.from(JSON.stringify({ sources: sources.slice(0, 63) + 'b' })));
  assert.throws(check, /was built with Typelith/, 'compare the entire hash');
  for (const file of [lib, shards]) {
    files.clear();
    for (const bad of ['{', 'null', '{}', '{"sources":42}', '{"sources":"short"}']) {
      files.set(file, Buffer.from(bad));
      assert.throws(check, error => error.message.includes(file), bad);
    }
  }
});

test('check, build, watch, test and plugin commands reject mismatched sources before reading the archive', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), 'lith-lib-stamp-'));
  const root = realpathSync(dir.path), entry = join(root, 'main.test.ts');
  const triple = rustTriple(process.platform, process.arch);
  const shards = join(root, 'lib/lith', triple);
  mkdirSync(shards, { recursive: true });
  mkdirSync(join(root, 'lib/lith/std'));
  writeFileSync(join(root, 'lib', libLlvmNames(process.platform)[0]), '');
  writeFileSync(join(shards, 'shards.stamp.json'), JSON.stringify({ sources: 'a'.repeat(64) }));
  writeFileSync(entry, '');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ lith: { lib: '${triple}.a' }, dependencies: { tool: 'file:./tool' } }));
  mkdirSync(join(root, 'tool'));
  writeFileSync(join(root, 'tool/package.json'), JSON.stringify({ name: 'tool', lith: { commands: { greet: './cmd.ts' }, lib: 'cmd.a' } }));
  writeFileSync(join(root, 'tool/cmd.ts'), '');
  const env = { PATH: process.env.PATH, LITH_HOME: root, LITH_CACHE_DIR: root };
  const archive = (name, digit) => {
    const file = join(root, name);
    writeFileSync(file, '');
    writeFileSync(file + '.stamp.json', JSON.stringify({ sources: digit.repeat(64), sha256: '0'.repeat(64) }));
    return file;
  };
  const project = archive(triple + '.a', 'b'), explicit = archive('override.a', 'c');
  const reject = async (file, digit, ...args) => {
    const { code, stderr: err } = await runLith([...args, '--jobs', '1'], { cwd: root, env });
    assert.equal(code, 1, err);
    assert.ok(err.includes(`${file} was built with Typelith ${digit.repeat(12)}, this toolchain is aaaaaaaaaaaa. Build it again with this toolchain`), err);
  };
  await reject(archive('aarch64-linux-android.a', 'd'), 'd', 'check', entry, '--target', 'aarch64-linux-android');
  await reject(explicit, 'c', 'build', entry, '--lib', explicit);
  await reject(project, 'b', 'watch', '--run', entry);
  await reject(explicit, 'c', 'dev', entry, '--inspect', '--lib', explicit);
  await reject(project, 'b', 'test', entry);
  await reject(explicit, 'c', 'test', entry, '--lib', explicit);
  await reject(archive('tool/cmd.a', 'f'), 'f', 'greet');
});

test('e2e: package.json "lith": { "lib": "..." } works without CLI --lib, and CLI --lib overrides it', async () => {
  const realLib = factoryArchive();

  const dir = mkdtempSync(join(tmpdir(), 'lith-lib-e2e-'));
  const cache = mkdtempSync(join(tmpdir(), 'lith-lib-cache-'));
  try {
    mkdirSync(join(dir, 'libs'), { recursive: true });
    const copiedLib = join(dir, 'libs/my-liblith.a');
    copyFileSync(realLib, copiedLib);
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      name: 'lib-from-pkgjson',
      type: 'module',
      lith: { lib: './libs/my-liblith.a' },
    }));
    const entry = join(dir, 'main.ts');
    writeFileSync(entry, 'console.log("pkg-lib-ok");\n');

    const run = await runLith(['run', entry, '--cache-dir', cache, '--jobs', '2']);
    assert.equal(run.code, 0, run.stderr);

    // And CLI --lib overrides package.json "lith.lib" (pointing to a missing path fails with explicit --lib error).
    const override = await runLith(['build', entry, '--lib', join(dir, 'missing-override.a'), '--cache-dir', cache]);
    assert.equal(override.code, 1);
    assert.match(override.stderr, /archive not found/);

    const named = await runLith(['check', entry, '--lib', 'lapis']);
    assert.equal(named.code, 1);
    assert.match(named.stderr, /--lib must be an explicit \.a archive path, got "lapis"/);

    // Even an existing extensionless file cannot act as a variant or archive.
    writeFileSync(join(dir, 'lapis'), '');
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'lib-from-pkgjson', lith: { lib: 'lapis' } }));
    const inPackage = await runLith(['check', entry]);
    assert.equal(inPackage.code, 1);
    assert.match(inPackage.stderr, /"lith\.lib" must be an explicit \.a archive path, got "lapis"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(cache, { recursive: true, force: true });
  }
});

test('resolveToolchain reads cpu and features from .a manifest runtime row', () => {
  const host = {
    platform: 'linux', arch: 'x64', env: () => undefined,
    join: (...p) => p.join('/'), exists: () => true,
  };
  const tc = resolveToolchain(
    host,
    'x86_64-unknown-linux-gnu',
    { liblith: 'l.a', allocator: 'a.o', linker: 'clang' },
    { cpu: 'znver4', features: '+avx2,+bmi2' },
  );
  assert.equal(tc.cpu, 'znver4');
  assert.equal(tc.features, '+avx2,+bmi2');
});


test('"lith.db" (generator config) and "lith.commands" are schema keys; their shapes are checked, other keys still error', () => {
  const db = [{ name: 'app', dialect: 'sqlite', migrations: './m', queries: './q' }];
  const cfg = parseLithConfig('/app/package.json', { lith: { db, commands: { db: './src/cli.mjs' } } });
  assert.deepEqual(cfg.db, db);
  assert.deepEqual(cfg.commands, { db: './src/cli.mjs' });
  assert.throws(() => parseLithConfig('/app/package.json', { lith: { db: {} } }), /"lith.db" must be a list/);
  assert.throws(() => parseLithConfig('/app/package.json', { lith: { commands: { db: 1 } } }), /"lith.commands" must map command names to module paths/);
  assert.throws(() => parseLithConfig('/app/package.json', { lith: { dbs: [] } }), /"lith" has unknown key "dbs"/);
});

test("the project can pin its installed toolchain version", () => {
  assert.equal(parseLithConfig("package.json", { lith: { toolchain: "1.2.0" } }).toolchain, "1.2.0");
  assert.throws(() => parseLithConfig("package.json", { lith: { toolchain: " " } }), /lith.toolchain/);
});

test("packages that need a newer toolchain are named, through others and not by the project's own word", () => {
  const pkg = (name, lith, dependencies = {}) => JSON.stringify({ name, version: "2.0.0", engines: { node: ">=20", ...(lith && { lith }) }, dependencies });
  const fs = memFs({
    "/proj/package.json": pkg("app", ">=9.0.0", { ui: "*", plain: "*" }), "/proj/src/main.ts": "",
    "/proj/node_modules/ui/package.json": pkg("ui", ">=0.1.0-main.8.gaaaaaaa", { base: "*" }), "/proj/node_modules/ui/src/index.ts": "",
    "/proj/node_modules/base/package.json": pkg("base", ">=0.1.0-main.10.gbbbbbbb"),
    "/proj/node_modules/plain/package.json": pkg("plain"), "/proj/node_modules/plain/index.ts": "",
  });
  const tooNew = version => tooNewPackages(fs, "/proj/src/main.ts", version);
  assert.deepEqual(tooNew("0.1.0-main.9.gccccccc"), ["base 2.0.0 needs lith 0.1.0-main.10.gbbbbbbb or newer, and this is 0.1.0-main.9.gccccccc"]);
  assert.equal(tooNew("0.1.0-alpha.1").length, 2);
  for (const version of ["0.1.0-main.10.gbbbbbbb", "0.1.0", "dev"]) assert.deepEqual(tooNew(version), []);
  assert.equal(publishedFor(fs, "/proj/node_modules/ui/src/index.ts"), "ui 2.0.0 was made for lith 0.1.0-main.8.gaaaaaaa");
  assert.equal(publishedFor(fs, "/proj/node_modules/plain/index.ts"), undefined);
});

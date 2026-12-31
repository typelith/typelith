// a macro program is its whole module graph, not its package directory. A package a macro imports at
// run time changes the macro: the compiler keys its cached expansions on the files the entry imports (transitively), the
// native host's bundle manifest records the files of the program it compiled and rebuilds when one changed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { factoryArchive } from './support/factory-archive.mjs';
import { DEPENDENCY_TABLES, MANIFEST_FIELDS } from '../src/fe/spec/package-manifest.ts';
import { digestReads, loadProgram, programSources, saveProgram, sourceReads } from '../src/driver/cache/program.ts';
import { openTier0 } from '../src/driver/cache/store.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';

// One cache for the file, so that the machine code of the compiler's sources is made once. The macro programs differ, and
// the versions of the packages in the last tests keep theirs apart.
const cacheDir = mkdtempSync(join(tmpdir(), 'lith-macro-graph-cache-'));
after(() => rmSync(cacheDir, { recursive: true, force: true }));

test('a program graph covers content and absence of every file; the cache round-trips it', () => {
  const host = createNodeCliHost();
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-graph-'));
  const dir = realpathSync(tmp.path);
  const a = join(dir, 'a.ts');
  const b = join(dir, 'b.ts');
  writeFileSync(a, 'one');
  writeFileSync(b, 'two');
  const sources = programSources(host, dir, new Map());
  const graphOf = (...files) => {
    const reads = sourceReads(), fs = digestReads(host.frontendFs, reads);
    for (const file of files) fs.readFileUtf8(file);
    return sources.capture(reads, []);
  };
  const first = graphOf(a, b), h0 = first.hash;
  assert.deepEqual(graphOf(b, a), first, 'order does not matter');
  writeFileSync(b, 'three');
  const second = graphOf(a, b), h1 = second.hash;
  assert.notEqual(h1, h0, 'a changed file changes the hash');
  assert.equal(sources.matches(first), false);
  rmSync(b);
  assert.equal(sources.matches(second), false, 'a removed file changes the hash');

  const cache = openTier0(host, join(dir, 'cache'));
  saveProgram(cache, 'k', { hasFinalizers: false, library: 'ab'.repeat(32), graph: second });
  assert.deepEqual(loadProgram(cache, 'k', () => true).graph, second);
  assert.deepEqual(second.rows, ["@app/a.ts", "@app/b.ts"].map(path => ({ kind: "file", path })));

  // VERIFY compares programs of the same sources; the entry of sources edited since is replaced
  const verify = openTier0({ ...host, env: name => name === 'LITH_VERIFY' ? 'cache' : host.env(name) }, join(dir, 'cache'));
  const program = (hasFinalizers, hash) => ({ hasFinalizers, library: 'ab'.repeat(32), graph: { rows: [{ kind: "file", path: "@app/a.ts" }], hash } });
  saveProgram(verify, 'k', program(false, h0));
  assert.equal(loadProgram(cache, 'k', () => true).graph.hash, h0);
  assert.throws(() => saveProgram(verify, 'k', program(true, h0)), /first difference/);
  // four programs share a key, the newest first, and each serves its own sources
  const digest = n => String(n).repeat(64), found = hash => loadProgram(cache, 'k', graph => graph.hash === hash)?.graph.hash;
  for (const n of [1, 2, 3]) saveProgram(cache, 'k', program(false, digest(n)));
  assert.deepEqual([h1, h0, digest(1), digest(2), digest(3)].map(found), [undefined, h0, digest(1), digest(2), digest(3)]);
  saveProgram(cache, 'k', program(true, digest(1)));
  assert.equal(loadProgram(cache, 'k', graph => graph.hash === digest(1)).hasFinalizers, true, 'made again: in its place');
  assert.equal(found(h0), h0);
});

test('a program graph holds the text that was compiled, and every nearer source that did not exist', () => {
  const host = createNodeCliHost();
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-program-graph-'));
  const dir = realpathSync(tmp.path);
  const [a, dep] = [join(dir, 'app/a.ts'), join(dir, 'node_modules/dep/index.ts')];
  const manifest = join(dir, 'node_modules/dep/package.json');
  for (const d of ['app', 'node_modules/dep']) mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(a, 'one');
  writeFileSync(dep, 'dep');
  writeFileSync(manifest, '{"name":"dep"}');
  const reads = sourceReads();
  const fs = digestReads(host.frontendFs, reads);
  for (const f of [a, dep, manifest]) fs.readFileUtf8(f);
  fs.resolvedPackage(a, 'dep', dep, false);
  const sources = programSources(host, join(dir, 'app'), new Map());
  // edited after the front end read it, before the program is recorded
  writeFileSync(a, 'two');
  const graph = sources.capture(reads, []);
  assert.equal(sources.matches(graph), false, 'the new text was not compiled');
  writeFileSync(a, 'one');
  assert.equal(sources.matches(graph), true);
  for (const file of ['app/node_modules/dep/package.json', 'node_modules/dep.ts', 'node_modules/dep.tsx']) {
    const path = join(dir, file);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, '{}');
    assert.equal(sources.matches(graph), false, file + ' would be found first');
    rmSync(file.startsWith('app/') ? join(dir, 'app/node_modules') : path, { recursive: true });
    assert.equal(sources.matches(graph), true);
  }
  writeFileSync(a, 'two');
  fs.readFileUtf8(a);
  assert.equal(sources.capture(reads, []), undefined, 'two reads differ');
  assert.equal(sources.capture({ files: new Map([[a, undefined]]), packages: new Map() }, []), undefined, 'no digest');
  assert.ok(sources.capture({ files: new Map([[a, undefined]]), packages: new Map() }, [join(dir, 'app')]), 'covered by the key');
});

test('a program graph holds what each link led to; a link moved during the build leaves no graph', () => {
  const host = createNodeCliHost();
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-program-links-'));
  const dir = realpathSync(tmp.path);
  const link = (at, target) => { rmSync(at, { force: true }); symlinkSync(target, at); };
  mkdirSync(join(dir, 'app/node_modules'), { recursive: true });
  // the same text everywhere: only where a link leads tells the packages and the files apart
  for (const v of ['v1', 'v2']) {
    mkdirSync(join(dir, v));
    writeFileSync(join(dir, v, 'package.json'), '{"name":"dep"}');
    writeFileSync(join(dir, v, 'index.ts'), 'dep');
    writeFileSync(join(dir, v + '.ts'), 'part');
  }
  const [a, dep, part] = ['app/a.ts', 'app/node_modules/dep', 'app/part.ts'].map(f => join(dir, f));
  writeFileSync(a, 'one');
  link(dep, join(dir, 'v1'));
  link(part, join(dir, 'v1.ts'));
  const sources = programSources(host, join(dir, 'app'), new Map());
  const read = (specifier = 'dep', target = join(dir, 'v1/index.ts'), mapped = false) => {
    const reads = sourceReads();
    const fs = digestReads(host.frontendFs, reads);
    for (const f of [a, part, join(dir, 'v1/index.ts'), join(dir, 'v1/package.json')]) fs.readFileUtf8(f);
    fs.resolvedPackage(a, specifier, target, mapped);
    return reads;
  };
  const graph = sources.capture(read(), []);
  assert.equal(sources.matches(graph), true);
  for (const [at, one, two] of [[dep, 'v1', 'v2'], [part, 'v1.ts', 'v2.ts']]) {
    const reads = read();
    link(at, join(dir, two));
    assert.equal(sources.matches(graph), false, two);
    assert.equal(sources.capture(reads, []), undefined, 'moved after the front end read it: ' + two);
    link(at, join(dir, one));
    assert.equal(sources.matches(graph), true, one);
  }
  // a nearer package of the name that is not taken counts too, and so does one that comes later
  mkdirSync(join(dir, 'app/src/node_modules/dep'), { recursive: true });
  assert.equal(sources.matches(graph), true, 'not on the way up from the importer');
  mkdirSync(join(dir, 'app/deep/node_modules/dep'), { recursive: true });
  const below = sourceReads();
  const fs = digestReads(host.frontendFs, below);
  for (const f of [join(dir, 'v1/index.ts'), join(dir, 'v1/package.json')]) fs.readFileUtf8(f);
  fs.resolvedPackage(join(dir, 'app/deep/b.ts'), 'dep', join(dir, 'v1/index.ts'), false);
  const passed = sources.capture(below, []);
  assert.equal(sources.matches(passed), true);
  writeFileSync(join(dir, 'app/deep/node_modules/dep/package.json'), '{}');
  assert.equal(sources.matches(passed), false, 'the nearer one can have the module now');
  rmSync(join(dir, 'app/deep'), { recursive: true });
  assert.equal(sources.matches(passed), false, 'the nearer one is gone');
  // where the import looks, which is not where the link leads
  writeFileSync(dep + '.ts', 'nearer');
  assert.equal(sources.matches(graph), false, 'a source beside the link comes first');
  rmSync(dep + '.ts');
  assert.equal(sources.matches(graph), true);
  rmSync(join(dir, 'app/src'), { recursive: true });
  // not found by its name: the config's paths may name any file, a package may import itself, anything else is not known
  assert.ok(sources.capture(read('alias', undefined, true), []));
  writeFileSync(join(dir, 'app/package.json'), '{"name":"app"}');
  assert.ok(sources.capture(read('app', a), []));
  assert.ok(sources.capture(read('#part', a), []));
  assert.equal(sources.capture(read('#dep'), []), undefined);
  assert.equal(sources.capture(read('other'), []), undefined);
  // a package whose sources are links finds itself too, as the compiler does in a toolchain made from a checkout
  mkdirSync(join(dir, 'app/src/hir'), { recursive: true });
  writeFileSync(join(dir, 'app/src/digest.ts'), 'digest');
  mkdirSync(join(dir, 'toolchain'));
  link(join(dir, 'toolchain/src'), join(dir, 'app/src'));
  link(join(dir, 'toolchain/package.json'), join(dir, 'app/package.json'));
  const readLinked = () => {
    const linked = sourceReads();
    const fs = digestReads(host.frontendFs, linked);
    fs.readFileUtf8(join(dir, 'toolchain/src/digest.ts'));
    fs.resolvedPackage(join(dir, 'toolchain/src/hir/hash.ts'), '#digest', join(dir, 'toolchain/src/digest.ts'), false);
    return linked;
  };
  assert.equal(sources.matches(sources.capture(readLinked(), [])), true);

  const manifest = join(dir, 'toolchain/package.json');
  rmSync(manifest);
  // No manifest on the way up: no lexical package, unless a directory above the temporary one holds a package.json.
  // Then the snapshot must still name the missing manifest, so that its return invalidates it.
  const without = sources.capture(readLinked(), []);
  if (without !== undefined) assert.ok(without.rows.some(({ path }) => path.endsWith('toolchain/package.json')), 'no lexical package');
  const mapping = file => JSON.stringify({ imports: { '#digest': './src/' + file } });
  writeFileSync(manifest, mapping('digest.ts'));
  if (without !== undefined) assert.equal(sources.matches(without), false, 'the missing manifest came back');
  writeFileSync(join(dir, 'app/src/other.ts'), 'other');
  const linked = readLinked();
  const selected = sources.capture(linked, []);
  assert.equal(sources.matches(selected), true);
  writeFileSync(manifest, mapping('other.ts'));
  assert.equal(sources.matches(selected), false, 'only the lexical imports map changed');
  assert.equal(sources.matches(sources.capture(linked, [])), false, 'changed during code generation');
  writeFileSync(join(dir, 'app/package.json'), mapping('digest.ts'));
  link(manifest, join(dir, 'app/package.json'));
  assert.equal(sources.matches(selected), false, 'same map reached through another manifest');
});

test('of a package.json what decides how the package is compiled counts', () => {
  const host = createNodeCliHost();
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-program-manifest-'));
  const dir = realpathSync(tmp.path), pkg = join(dir, 'node_modules/dep'), manifest = join(pkg, 'package.json');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'index.ts'), 'dep');
  const plain = {
    name: 'dep', type: 'module', lith: {}, sideEffects: false, workspaces: [], exports: { a: './a.ts', b: './b.ts' }, imports: {}, main: 'a', types: 'a', typings: 'a',
    typesVersions: {}, tsconfig: 'a', typescript: {}, version: '1.0.0', description: 'a', license: 'MIT', engines: { lith: '>=1' }, lithInterface: 'a',
    dependencies: { other: '^1.0.0', near: 'file:../near' }, devDependencies: {}, peerDependencies: {},
  };
  const write = change => writeFileSync(manifest, JSON.stringify({ ...plain, ...change }));
  const capture = (modules, sources = programSources(host, dir, new Map())) => {
    const reads = sourceReads(), fs = digestReads(host.frontendFs, reads);
    for (const file of [manifest, join(pkg, 'index.ts'), ...modules ?? []]) fs.readFileUtf8(file);
    const graph = sources.capture(reads, [], modules);
    return () => sources.matches(graph);
  };
  write({});
  const same = capture([]), whole = capture([manifest]), command = capture(undefined);
  const counts = (change, expected) => {
    write(change);
    const what = JSON.stringify(change);
    assert.equal(same(), expected, what);
    assert.equal(whole(), false, 'imported as JSON: ' + what);
    assert.equal(command(), false, 'the modules are not known: ' + what);
    write({});
    assert.ok(same() && whole() && command());
  };
  assert.deepEqual(MANIFEST_FIELDS.filter(field => !(field in plain)), []);
  for (const field of MANIFEST_FIELDS) {
    counts({ [field]: 'changed' }, false);
    counts({ [field]: undefined }, false);
  }
  counts({ exports: { b: './b.ts', a: './a.ts' } }, false); // conditions are tried in their order
  for (const table of DEPENDENCY_TABLES) counts({ [table]: { ...plain[table], near: 'link:../elsewhere' } }, false);
  for (const change of [{ version: '2.0.0' }, { description: 'b' }, { license: 'ISC' }, { engines: { lith: '>=2' } }, { lithInterface: 'b' },
    { dependencies: { other: '^2.0.0', near: 'file:../near' } }, { peerDependencies: { peer: '1' } }]) counts(change, true);

  // the checker takes two copies for one package if their names and versions agree, whatever else they say: then the version counts
  const copy = join(dir, 'copy/package.json');
  mkdirSync(join(dir, 'copy'));
  for (const other of [{}, { version: '2.0.0' }, { main: 'b' }, { name: 'other' }]) {
    writeFileSync(copy, JSON.stringify({ ...plain, ...other }));
    const reads = sourceReads(), fs = digestReads(host.frontendFs, reads), sources = programSources(host, dir, new Map());
    for (const file of [manifest, copy]) fs.readFileUtf8(file);
    const both = sources.capture(reads, [], []);
    assert.equal(sources.matches(both), true);
    writeFileSync(copy, JSON.stringify({ ...plain, ...other, version: '3.0.0' }));
    assert.equal(sources.matches(both), 'name' in other, JSON.stringify(other));
  }
});

test('a package the macro imports is part of its fingerprint: editing it re-expands', { timeout: 120000 }, async () => {
  const host = createNodeCliHost();
  const liblith = factoryArchive();
  const root = mkdtempSync(join(tmpdir(), 'lith-macro-graph-app-'));
  try {
    const app = join(root, 'app');
    const modules = join(app, 'node_modules');
    const pkg = join(modules, 'tag-macro');
    const lib = join(modules, 'tag-lib');
    mkdirSync(pkg, { recursive: true });
    mkdirSync(lib, { recursive: true });
    writeFileSync(join(lib, 'index.ts'), 'export function tag(): string { return "v1"; }\n');
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({
      name: 'tag-macro',
      type: 'module',
      exports: { './api': './api.ts' },
    }));
    writeFileSync(join(pkg, 'api.ts'), 'export { tagged } from "./macro.js" with { type: "macro" };\n');
    // the helper is another package's directory, outside the macro package's own
    writeFileSync(join(pkg, 'macro.ts'), `
import { tag } from "../tag-lib/index.ts";
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const tagged = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), tag()));
}
`);
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'tag-app', type: 'module', dependencies: { 'tag-macro': '0.0.0' } }));
    writeFileSync(join(app, 'tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
    writeFileSync(join(app, 'main.ts'), 'import { tagged } from "tag-macro/api";\nconsole.log(tagged());\n');

    // one process per build: Node caches an imported macro module for the life of the process
    const build = async (out) => {
      const done = spawnSync(nativeLith(), ['build', '--project', join(app, 'tsconfig.json'), '-o', out, '--cache-dir', cacheDir, '--jobs', '2'], {
        encoding: 'utf8', env: { ...process.env, LITH_LIBLITH_A: liblith },
      });
      assert.equal(done.status, 0, done.stderr);
      const run = spawnSync(out, [], { encoding: 'utf8' });
      assert.equal(run.status, 0, run.stderr);
      return run.stdout;
    };
    assert.equal(await build(join(root, 'a1')), 'v1\n');
    assert.equal(await build(join(root, 'a2')), 'v1\n');
    writeFileSync(join(lib, 'index.ts'), 'export function tag(): string { return "v2"; }\n');
    assert.equal(await build(join(root, 'a3')), 'v2\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a macro of the project itself is compiled again only when a file that it is made of has changed', { timeout: 600000 }, () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-own-'));
  const root = realpathSync(tmp.path), app = join(root, 'app');
  const write = (file, text) => { mkdirSync(join(root, file, '..'), { recursive: true }); writeFileSync(join(root, file), text); };
  const lib = (at, text) => {
    write(at + '/node_modules/tag-lib/package.json', JSON.stringify({ name: 'tag-lib', type: 'module', exports: './index.ts' }));
    write(at + '/node_modules/tag-lib/index.ts', `export const tag: string = "${text}";\n`);
  };
  const main = n => write('app/main.ts', `import { tagged } from "./macro.js" with { type: "macro" };\nconsole.log(tagged(), ${n});\n`);
  write('app/package.json', JSON.stringify({ name: 'tag-app', type: 'module' }));
  write('app/tsconfig.json', JSON.stringify({ extends: createNodeCliHost().baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
  write('app/macro.ts', `
import { readFileSync } from "lith:fs";
import { tag } from "tag-lib";
import { part } from "./part";
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const tagged = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  const text = part + " " + tag + " " + readFileSync(ctx.packageDir + "/text.txt", "utf8");
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), text));
}
`);
  write('app/part/index.ts', 'export const part: string = "part";\n');
  write('app/text.txt', 'one');
  lib('.', 'lib');
  main(1);
  const build = () => {
    const out = join(root, 'out'), done = spawnSync(nativeLith(), ['build', '--project', join(app, 'tsconfig.json'), '-o', out, '--cache-dir', cacheDir, '--jobs', '4'],
      { encoding: 'utf8', env: { ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1' } });
    assert.equal(done.status, 0, done.stderr);
    return [/^macro timing \((\w+)/m.exec(done.stderr)?.[1], spawnSync(out, [], { encoding: 'utf8' }).stdout];
  };
  assert.deepEqual(build(), ['cold', 'part lib one 1\n']);
  main(2);
  write('app/notes.txt', 'nobody reads this');
  assert.deepEqual(build(), ['warm', 'part lib one 2\n'], 'the program and another file of the project');
  write('app/text.txt', 'two');
  assert.deepEqual(build(), ['warm', 'part lib two 2\n'], 'a file that the macro reads when it runs');
  write('app/part/index.ts', 'export const part: string = "other";\n');
  assert.deepEqual(build(), ['cold', 'other lib two 2\n'], 'a file that it is made of');
  write('app/part/index.ts', 'export const part: string = "part";\n');
  assert.deepEqual(build(), ['warm', 'part lib two 2\n'], 'as it was before: its own program, not the one built last under the same key');
  write('app/part.ts', 'export const part: string = "nearer";\n');
  assert.deepEqual(build(), ['cold', 'nearer lib two 2\n'], 'a file that comes before the one that was found');
  lib('app', 'own');
  assert.deepEqual(build(), ['cold', 'nearer own two 2\n'], 'a package that is nearer than the one that was found');
  main(3);
  assert.deepEqual(build(), ['warm', 'nearer own two 3\n']);
});

test('two copies of a macro package in one program are refused: their macros have one name', { timeout: 120000 }, () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-twice-'));
  const app = realpathSync(tmp.path);
  const write = (file, text) => { mkdirSync(join(app, file, '..'), { recursive: true }); writeFileSync(join(app, file), text); };
  const copy = (at, version) => {
    write(at + '/package.json', JSON.stringify({ name: 'tag-macro', version, type: 'module', exports: { './api': './api.ts' } }));
    write(at + '/api.ts', 'export { tagged } from "./macro.js" with { type: "macro" };\n');
    write(at + '/macro.ts', 'export { tagged } from "./impl.js";\n');
    write(at + '/impl.ts', `
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const tagged = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), "${version}"));
}
`);
  };
  copy('node_modules/tag-macro', '1.0.0');
  copy('node_modules/user/node_modules/tag-macro', '2.0.0');
  write('node_modules/user/package.json', JSON.stringify({ name: 'user', type: 'module', exports: './index.ts' }));
  write('node_modules/user/index.ts', 'import { tagged } from "tag-macro/api";\nexport const theirs: string = tagged();\n');
  write('package.json', JSON.stringify({ name: 'tag-app', type: 'module' }));
  write('tsconfig.json', JSON.stringify({ extends: createNodeCliHost().baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
  write('main.ts', 'import { tagged } from "tag-macro/api";\nimport { theirs } from "user";\nconsole.log(tagged(), theirs);\n');
  const done = spawnSync(nativeLith(), ['build', '--project', join(app, 'tsconfig.json'), '-o', join(app, 'out'), '--cache-dir', cacheDir, '--jobs', '4'],
    { encoding: 'utf8', env: { ...process.env, LITH_LIBLITH_A: factoryArchive() } });
  assert.equal(done.status, 1, done.stderr);
  assert.match(done.stderr, /TSS0001: .* are both the module 'tag-macro:macro\.ts'/);
});

for (const layout of ['linked from a workspace', 'copied into node_modules']) {
  test(`one macro program serves projects at every depth: packages ${layout}`, { timeout: 600000 }, t => {
    const host = createNodeCliHost();
    using tmp = mkdtempDisposableSync(join(tmpdir(), 'lith-macro-depth-'));
    const root = realpathSync(tmp.path);
    // A package.json above the temporary directory of the build is not part of the program
    writeFileSync(join(root, 'package.json'), '{"name":"home","type":"commonjs"}');
    mkdirSync(join(root, 'tmp'));
    const write = (dir, version) => {
      for (const name of ['tag-macro', 'tag-lib']) mkdirSync(join(dir, name), { recursive: true });
      writeFileSync(join(dir, 'tag-lib/package.json'), JSON.stringify({ name: 'tag-lib', type: 'module', exports: './index.ts' }));
      writeFileSync(join(dir, 'tag-lib/index.ts'), 'export function tag(): string { return "lib"; }\n');
      writeFileSync(join(dir, 'tag-macro/package.json'), JSON.stringify({
        name: 'tag-macro', version, type: 'module', exports: { './api': './api.ts' }, dependencies: { 'tag-lib': '*' },
      }));
      writeFileSync(join(dir, 'tag-macro/api.ts'), 'export { tagged } from "./macro.js" with { type: "macro" };\n');
      writeFileSync(join(dir, 'tag-macro/macro.ts'), `
import { tag } from "tag-lib";
import { TY_STRING, defineMacro, type TirMacroContext } from "@typelith/compiler/macro-sdk"; export const tagged = defineMacro<() => string>(expand); function expand(ctx: TirMacroContext): void {
  ctx.editor.replaceSiteWith(ctx.editor.litStr(ctx.editor.internPrimitiveType(TY_STRING), tag() + " ${version}"));
}
`);
    };
    /** A project in `at` that gets version `version` of the packages; what its build says of the macro program, and what it prints. */
    const run = (at, version, install = layout) => {
      const app = join(root, at), modules = join(app, 'node_modules');
      if (!existsSync(app)) {
        mkdirSync(modules, { recursive: true });
        if (install.startsWith('copied')) write(modules, version);
        else if (install === 'pnpm') {
          // each package in a directory of its own, with links to what it needs beside it
          write(join(root, 'store'), version);
          const pnpm = spawnSync('pnpm', ['--version'], { encoding: 'utf8', cwd: root, shell: process.platform === 'win32' });
          t.diagnostic(pnpm.status === 0 ? `linked by pnpm ${pnpm.stdout.trim()}` : 'linked by hand: there is no pnpm here');
          if (pnpm.status === 0) {
            for (const name of ['tag-macro', 'tag-lib']) execFileSync('tar', ['-czf', join(root, name + '.tgz'), '-C', join(root, 'store'), name]);
            const file = name => 'file:' + join(root, name + '.tgz');
            writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'tag-app', dependencies: { 'tag-macro': file('tag-macro') } }));
            writeFileSync(join(app, 'pnpm-workspace.yaml'), `packages: ['.']\noverrides:\n  tag-lib: ${file('tag-lib')}\nstoreDir: ${join(root, 'pnpm-store')}\npackageImportMethod: copy\n`);
            const done = spawnSync('pnpm', ['install', '--offline', '--ignore-scripts'], { encoding: 'utf8', cwd: app, shell: process.platform === 'win32' });
            assert.equal(done.status, 0, done.stdout + done.stderr);
          } else {
            const place = name => join(modules, '.pnpm', name + '@1', 'node_modules');
            for (const name of ['tag-macro', 'tag-lib']) {
              mkdirSync(place(name), { recursive: true });
              renameSync(join(root, 'store', name), join(place(name), name));
            }
            symlinkSync(join(place('tag-lib'), 'tag-lib'), join(place('tag-macro'), 'tag-lib'), 'junction');
            symlinkSync(join(place('tag-macro'), 'tag-macro'), join(modules, 'tag-macro'), 'junction');
          }
        }
        else {
          const workspace = join(root, 'workspace', version);
          write(workspace, version);
          rmSync(join(workspace, 'tag-macro/node_modules'), { recursive: true, force: true });
          mkdirSync(join(workspace, 'tag-macro/node_modules'));
          symlinkSync(join(workspace, 'tag-lib'), join(workspace, 'tag-macro/node_modules/tag-lib'), 'junction');
          symlinkSync(join(workspace, 'tag-macro'), join(modules, 'tag-macro'), 'junction');
        }
        writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'tag-app', type: 'module', dependencies: { 'tag-macro': '*' } }));
        writeFileSync(join(app, 'tsconfig.json'), JSON.stringify({ extends: host.baseTsconfig, compilerOptions: { moduleResolution: 'bundler' }, files: ['main.ts'] }));
        writeFileSync(join(app, 'main.ts'), 'import { tagged } from "tag-macro/api";\nconsole.log(tagged());\n');
      }
      const out = join(app, 'out');
      const done = spawnSync(nativeLith(), ['build', '--project', join(app, 'tsconfig.json'), '-o', out, '--cache-dir', cacheDir, '--jobs', '4'],
        { encoding: 'utf8', env: { ...process.env, LITH_LIBLITH_A: factoryArchive(), LITH_TIMING: '1', TMPDIR: join(root, 'tmp'), TEMP: join(root, 'tmp') } });
      assert.equal(done.status, 0, done.stderr);
      return [/^macro timing \((\w+)/m.exec(done.stderr)?.[1], spawnSync(out, [], { encoding: 'utf8' }).stdout];
    };
    const [v1, v2] = ['1', '2'].map(v => layout.split(' ')[0] + v);
    assert.deepEqual(run('one', v1), ['cold', `lib ${v1}\n`]);
    assert.deepEqual(run('a/b/two', v1), ['warm', `lib ${v1}\n`], 'a deeper project');
    assert.deepEqual(run('one', v1), ['warm', `lib ${v1}\n`], 'the first project after it');
    assert.deepEqual(run('pnpm', v1, 'pnpm'), ['warm', `lib ${v1}\n`], 'the same packages, linked');
    writeFileSync(join(realpathSync(join(root, 'pnpm/node_modules/tag-macro')), '../tag-lib/index.ts'), 'export function tag(): string { return "mine"; }\n');
    assert.deepEqual(run('pnpm', v1), ['cold', `mine ${v1}\n`], 'one of them changed');
    assert.deepEqual(run('one', v1), ['warm', `lib ${v1}\n`], 'and the other keeps its program under the same key');
    const republish = (at, version) => {
      for (const name of ['tag-macro', 'tag-lib']) {
        const file = join(root, at, 'node_modules', name, 'package.json');
        if (existsSync(file)) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), version }));
      }
    };
    republish('one', '9.9.9');
    writeFileSync(join(root, 'one/node_modules/tag-macro/README.md'), 'text');
    assert.deepEqual(run('one', v1), ['warm', `lib ${v1}\n`], 'published again with another version and a file that is not compiled');
    const macro = join(root, 'one/node_modules/tag-macro/macro.ts');
    const plain = readFileSync(macro, 'utf8');
    writeFileSync(macro, plain.replace('tag() +', `tag() + /"version":"([^"]+)/.exec(readFileSync(ctx.packageDir + "/package.json", "utf8"))![1]! +`)
      .replace('import', 'import { readFileSync } from "lith:fs";\nimport'));
    assert.deepEqual(run('one', v1), ['cold', `lib9.9.9 ${v1}\n`], 'a macro that reads its package.json when it runs');
    republish('one', '9.9.8');
    assert.deepEqual(run('one', v1), ['warm', `lib9.9.8 ${v1}\n`], 'is the same program, and its modules are expanded again');
    republish('one', '9.9.9');
    writeFileSync(macro, plain.replace('tag() +', 'tag() + manifest.version +').replace('import', 'import manifest from "./package.json" with { type: "json" };\nimport'));
    assert.deepEqual(run('one', v1), ['cold', `lib9.9.9 ${v1}\n`], 'a macro that imports its package.json');
    republish('one', '9.9.10');
    assert.deepEqual(run('one', v1), ['cold', `lib9.9.10 ${v1}\n`], 'has all of it in the program');
    assert.deepEqual(run('new', v2), ['cold', `lib ${v2}\n`], 'another version of the packages');
    assert.deepEqual(run('one', v1), ['warm', `lib9.9.10 ${v1}\n`], 'both versions are kept');
  });
}

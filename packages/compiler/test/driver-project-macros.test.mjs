// Which macro files a build loads: those that the modules of the round need, and each set of them once.
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadNodeTypedMacro } from '../../host-node/src/typed-macro.mjs';
import { LIBRARY_MACROS, ProjectMacros, libraryMacroFiles } from '../src/driver/project-macros.ts';

const file = (moduleKey) => ({ moduleKey, file: '/p/' + moduleKey, exports: ['m'] });
const ui = file('ui:macros.ts'), words = file('words:macros.ts');

test('a macro program is built when first used, for the used files only, and kept', async () => {
  const built = [];
  let disposed = 0;
  const macros = new ProjectMacros(({ moduleKey, file: entry, exports }) => ({ name: moduleKey, dir: '/p', entry, exports, options: undefined }), async (packages) => {
    built.push(packages.map((p) => p.name));
    return {
      macroImplHash: 'a'.repeat(32), packages, sources: ['/m.ts'], current: () => true,
      expander: { registry: new Set(), hasFinalizers: false }, dispose: async () => { disposed++; },
    };
  }, () => 0);
  assert.deepEqual(await macros.environment([]), {}, 'no macro, and nothing of one in the keys');
  assert.equal(macros.ofPackages, false);
  assert.deepEqual(built, []);
  assert.ok((await macros.environment([words])).macroImplHash);
  assert.equal(macros.ofPackages, true);
  assert.deepEqual(await macros.environment([]), {});
  assert.ok((await macros.environment([words])).macroImplHash);
  assert.deepEqual(built, [[words.moduleKey]]);
  await macros.environment([{ moduleKey: "std:macros/ffi.ts", file: "/s/ffi.ts", exports: ["dlopen"] }]);
  assert.equal(macros.ofPackages, false, "those of the standard library do not count");
  built.length = 0;
  await macros.environment([words, ui]);
  assert.deepEqual(built.at(-1), [ui.moduleKey, words.moduleKey], 'the order of the files is no other program');
  await macros.environment([ui, words]);
  assert.equal(built.length, 1);
  await macros.dispose();
  assert.equal(disposed, 3);
});

test('a compiled macro program has all macro files of the library, so what is used of it makes no other one', async () => {
  const built = [], all = libraryMacroFiles('/std'), [ffi, serde] = ['ffi', 'serde'].map((name) => all.find(({ moduleKey }) => moduleKey === `std:macros/${name}.ts`)), entries = all.map((f) => f.file);
  const macros = new ProjectMacros(({ moduleKey, file: entry, exports }) => ({ name: moduleKey, dir: '/p', entry, exports, options: undefined }), async (packages) => {
    built.push(packages.map((p) => p.entry));
    return { macroImplHash: 'a'.repeat(32), packages, sources: [], current: () => true, expander: { registry: new Set(), hasFinalizers: false }, dispose: async () => {} };
  }, () => 0, all);
  assert.deepEqual(await macros.environment([]), {}, 'a program without macros still loads none');
  for (const used of [[ffi], [serde], [serde, ffi]]) await macros.environment(used);
  assert.deepEqual(built, [entries]);
  await macros.environment([words]);
  await macros.environment([ffi, words]);
  assert.deepEqual(built.slice(1), [[...entries, words.file]]);
});

test('the list of the library has every macro file of it, with all its macros', async () => {
  const dir = join(import.meta.dirname, '../../std/macros'), names = readdirSync(dir).filter((name) => name.endsWith('.ts'));
  const found = await Promise.all(names.map(async (name) => ['macros/' + name, Object.keys((await loadNodeTypedMacro(join(dir, name))).exports).sort()]));
  assert.deepEqual(LIBRARY_MACROS, Object.fromEntries(found));
});

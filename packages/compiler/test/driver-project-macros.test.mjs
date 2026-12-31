// Which macro files a build loads: those that the modules of the round need, and each set of them once.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProjectMacros } from '../src/driver/project-macros.ts';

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

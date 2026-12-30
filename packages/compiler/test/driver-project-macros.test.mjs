// Which macro packages a build loads: those that a module of the program can use, by the manifests alone.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProjectMacros, macrosUsedBy } from '../src/driver/project-macros.ts';

const pkg = (name, triggers) => ({ name, dir: '/p/node_modules/' + name, triggers, imports: [], decorators: [] });
const ui = pkg('ui-compiler', ['ui:src/jsx.ts#jsx']);
const words = pkg('words', ['words:api.ts#t']);

test('a package is used when the program has a module of a package its triggers are declared in', () => {
  assert.deepEqual(macrosUsedBy([ui, words], ['@app/main.ts', 'uix:src/jsx.ts']), []);
  assert.deepEqual(macrosUsedBy([ui, words], ['@app/main.ts', 'ui:src/other.ts']), [ui]);
  assert.deepEqual(macrosUsedBy([ui, words], ['words:api.ts', 'ui:src/jsx.ts']), [ui, words]);
});

test('a macro program is built when first used, for the used packages only, and kept', async () => {
  const built = [];
  let disposed = 0;
  const macros = new ProjectMacros(() => [ui, words], async (names) => {
    built.push([...names]);
    return {
      macroImplHash: 'a'.repeat(32), packages: [ui, words].filter((p) => names.has(p.name)), sources: ['/m.ts'], current: () => true,
      expander: { registry: new Set(), importTriggers: new Set(), hasFinalizers: false }, dispose: async () => { disposed++; },
    };
  }, () => 0);
  assert.deepEqual(await macros.environment(['@app/main.ts']), {}, 'no macro, and nothing of one in the keys');
  assert.deepEqual(built, []);
  assert.ok((await macros.environment(['words:api.ts'])).macroImplHash);
  assert.deepEqual(await macros.environment(['@app/main.ts']), {});
  assert.ok((await macros.environment(['words:api.ts'])).macroImplHash);
  assert.deepEqual(built, [['words']]);
  await macros.dispose();
  assert.equal(disposed, 1);
});

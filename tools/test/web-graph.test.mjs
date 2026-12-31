import assert from 'node:assert/strict';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { macrosInWebGraph } from '../gates/web-graph.mjs';

test('a macro behind the condition of lith is no part of the Web, one behind the default is', () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), 'web-graph-'));
  const root = tmp.path, write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
  };
  write('packages/ui/package.json', { name: 'ui', exports: { '.': { lith: './src/index.ts', default: './dist/index.js' } }, imports: { '#macros': { lith: './src/native.ts', default: './src/web.ts' } } });
  write('packages/ui/src/index.ts', 'import { m } from "#macros";\nexport * from "words/more";\nexport const x = m;\n');
  write('packages/ui/src/native.ts', 'export { m } from "./m.ts" with { type: "macro" };\n');
  write('packages/ui/src/web.ts', 'export const m = 1;\n');
  write('packages/words/package.json', { name: 'words', exports: { './more': './more.ts' } });
  write('packages/words/more.ts', 'export const y = 1;\n');
  const run = isGenerated => macrosInWebGraph(root, ['ui', 'words'].map(name => join(root, 'packages', name)), isGenerated);
  assert.deepEqual(run(), { found: [], unbuilt: [], files: 3 });
  write('packages/ui/src/web.ts', 'import { m as macro } from "./m.ts" with { type: "macro" };\nexport const m = macro();\n');
  assert.deepEqual(run().found, ['packages/ui/src/index.ts -> packages/ui/src/web.ts imports macros from "./m.ts"']);
  write("packages/words/more.ts", "export * from './gone.ts';\n");
  write("packages/ui/src/web.ts", "export const m = 1;\n");
  write("packages/words/package.json", { name: "words", exports: { "./more": "./more.ts", "./lost": "./lost.ts", "./all/*": "./all/*.ts" } });
  write("packages/words/all/deep/one.ts", "import 'lith:macro';\n");
  assert.deepEqual(run().found, ["packages/words ./lost leads to no source", "packages/words/more.ts: \"./gone.ts\" leads to no source",
    "packages/words/all/deep/one.ts imports macros from \"lith:macro\""], "what cannot be followed is told");
  const { found, unbuilt } = run(file => file.endsWith('gone.ts'));
  assert.deepEqual([found.length, unbuilt], [2, ['packages/words/gone.ts']], "a generated file that is not there is named, and is no error");
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';
import { createContext, transform } from '../dist/lapis-compiler/src/transform.js';

test('generated collections import only the registration entry', () => {
  const context = createContext();
  context.styleOf('p-2');
  const code = context.webModule();
  assert.match(code, /from "@lapisui\/core\/compiler-runtime"/);
  assert.doesNotMatch(code, /lapis\/(web|native|host)\b/);
});

test('source cannot import or re-export compiler registrations', () => {
  for (const text of [
    'import "@lapisui/core/compiler-runtime"',
    'import type {StyleLookup} from "@lapisui/core/compiler-runtime"',
    'export * from "@lapisui/core/compiler-runtime"',
    'const module = import("@lapisui/core/compiler-runtime")',
  ]) assert.throws(() => transform({file:'source.ts', text}), /reserved for compiler-generated/);
});

test('a native build refuses what only the browser has', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lapis-web-only-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'node_modules/@lapisui'), { recursive: true });
  symlinkSync(fileURLToPath(new URL('../../lapis', import.meta.url)), join(dir, 'node_modules/@lapisui/core'), 'junction');
  writeFileSync(join(dir, 'package.json'), '{"name":"web-only","type":"module"}');
  for (const entry of ['web', 'compiler-runtime']) {
    writeFileSync(join(dir, 'main.ts'), `import * as entry from "@lapisui/core/${entry}";\nconsole.log(typeof entry);\n`);
    const { status, stderr } = spawnSync(nativeLith(), ['check', 'main.ts'], { cwd: dir, encoding: 'utf8' });
    assert.equal(status, 1, stderr);
    assert.match(stderr, new RegExp(`main\\.ts:1:24: error TS2307: Cannot find module '@lapisui/core/${entry}'`));
  }
});

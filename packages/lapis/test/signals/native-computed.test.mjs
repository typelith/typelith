// What a computed is, as the compiled program sees it: Node takes any cast for true.
import test from 'node:test'; import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildProgram } from "../../../compiler/test/support/build-program.mjs";

const lith = resolve(import.meta.dirname, '../../../..');
for (const mode of ['--dev', '--release']) test('a computed reads signals and other computeds in a compiled program, ' + mode, () => {
  const dir = mkdtempSync(join(tmpdir(), 'lapis-computed-')), project = join(dir, 'tsconfig.json'), exe = join(dir, 'program');
  try {
    writeFileSync(project, JSON.stringify({ extends: join(lith, 'tests/lapis-probe/tsconfig.hello.json'), files: [join(import.meta.dirname, 'native-computed.ts')], include: [] }));
    buildProgram([mode, '--project', project, '-o', exe], { cwd: lith });
    assert.equal(execFileSync(exe, { encoding: 'utf8' }), '4\n10 4,10\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

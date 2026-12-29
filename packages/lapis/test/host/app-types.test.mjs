import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateAppTypes } from '../../gen-app-types.mjs';
import { ar, elf, enc } from '../../../compiler/test/support/archive-builder.mjs';

test('package declarations come from the archive and unchanged output is preserved', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lapis-types-'));
  try {
    const archive = join(dir, 'liblith.a'), output = join(dir, 'types/app-lapis.d.ts');
    const rows = [{ k: 'fn', m: 'lith:native:lapis', rt: 1, abi: 'status-out', sym: 'lithapp_lapis_answer',
      name: 'answer', params: [], result: { kind: 'number', repr: 'f64' } }];
    const bytes = () => ar([{ name: 'host.o', data: elf([{ name: '.lith_manifest', data: enc(rows.map(r => JSON.stringify(r)).join('\n') + '\n') }]) }]);
    writeFileSync(archive, bytes());
    assert.equal(generateAppTypes(archive, output), output);
    assert.match(readFileSync(output, 'utf8'), /declare module "lith:native:lapis"/);
    assert.match(readFileSync(output, 'utf8'), /answer\(\): number;/);
    const stamp = statSync(output).mtimeMs;
    generateAppTypes(archive, output);
    assert.equal(statSync(output).mtimeMs, stamp);
    rows[0].name = 'updated';
    writeFileSync(archive, bytes());
    generateAppTypes(archive, output);
    assert.match(readFileSync(output, 'utf8'), /updated\(\): number;/);
    rows[0].m = 'lith:native:other';
    writeFileSync(archive, bytes());
    assert.throws(() => generateAppTypes(archive, output), /no lith:native:lapis manifest/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

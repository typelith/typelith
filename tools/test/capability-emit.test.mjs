// Keep contract type checks. Also compile a consumer of each public entry,
// through TIR, lowering and LLVM emission. No host capability is invoked.
import { test } from 'node:test';
import { nativeLith } from '../lib/native-lith.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dirname, '../..');
const entries = { app: 'info()', browser: 'openInApp("https://example.org")', clipboard: 'readText()', share: 'canShare()' };
for (const [pkg, call] of Object.entries(entries)) {
  test('emit public @lapisui/' + pkg + ' call', () => {
    using work = mkdtempDisposableSync(join(tmpdir(), 'cap-emit-'));
    const cwd = work.path;
    mkdirSync(join(cwd, 'node_modules/@lapisui'), { recursive: true });
    symlinkSync(join(root, 'packages', pkg), join(cwd, 'node_modules/@lapisui', pkg), 'dir');
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ name: 'emit-probe', type: 'module', dependencies: { ['@lapisui/' + pkg]: '*' } }));
    const fn = call.split('(')[0];
    writeFileSync(join(cwd, 'main.ts'), 'import { ' + fn + ' } from "@lapisui/' + pkg + '";\nconsole.log(' + call + ');\n');
    const out = join(cwd, 'ir');
    mkdirSync(out);
    const result = spawnSync(nativeLith(), ['build', '--release', 'main.ts', '--emit', 'll', '-o', out], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.ok(readdirSync(out).some(file => file.endsWith('.ll') && /^define /m.test(readFileSync(join(out, file), 'utf8'))),
      'missing emitted LLVM definitions');
  });
}

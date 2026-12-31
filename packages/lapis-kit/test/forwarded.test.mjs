import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProgram, runProgram } from '../../compiler/test/support/build-program.mjs';
import { CONTROL, project } from './consumer.mjs';

for (const mode of ['--dev', '--release']) test('native parts keep their default role and name behind a forwarding component; JSX in a method calls the method of the parent ' + mode, t => {
  const out = mkdtempSync(join(tmpdir(), 'lapis-kit-forwarded-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exe = join(out, 'app');
  buildProgram([mode, '--jobs', '4', '--project', join(project, 'tsconfig.forwarded.json'), '-o', exe], { cwd: project });
  const stdout = runProgram(exe, [], { cwd: out, timeout: 30000, env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' } });
  assert.deepEqual(stdout.trim().split('\n').filter(line => line !== ''), [
    '- Window [focused]',
    '  - Button "Save"',
    '  - Tab "Files"',
    '  - ProgressIndicator "Loading"',
    '  - ProgressIndicator "Syncing"',
    '  - Region "Photos"',
    '    - Label "One"',
    '  - Group "Covers"',
    '    - Label "Two"',
    'focus true',
    'height ' + CONTROL,
    'parent leaf',
  ]);
});

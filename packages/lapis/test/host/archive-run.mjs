import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildProgram, runProgram } from '../../../compiler/test/support/build-program.mjs';

const programs = new Map();
process.once('exit', () => {
  for (const { dir } of programs.values()) rmSync(dir, { recursive: true, force: true });
});

export function runArchive(source, expected) {
  if (!programs.has(source)) programs.set(source, build(source));
  const { output } = programs.get(source);
  assert.equal(runProgram(output, [], { timeout: 30000,
    env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' } }).trim(), expected);
}

function build(source) {
  const lith = resolve(import.meta.dirname, '../../../..');
  const dir = mkdtempSync(join(tmpdir(), 'lapis-unmount-'));
  try {
    const project = join(dir, 'tsconfig.json'), output = join(dir, 'unmount');
    // the project depends on @lapisui/compiler like every Lapis app: @lapisui/primitives is JSX, its macro lowers it
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'lapis-native-fixture', private: true, type: 'module',
      dependencies: { '@lapisui/compiler': 'file:' + join(lith, 'packages/lapis-compiler') } }));
    writeFileSync(project, JSON.stringify({
      extends: join(lith, 'tests/lapis-probe/tsconfig.hello.json'),
      files: [join(import.meta.dirname, source)], include: [],
    }));
    buildProgram(['--dev', ...(process.env.LITH_LAPIS_ARCHIVE ? ['--lib', process.env.LITH_LAPIS_ARCHIVE] : []), '--project', project, '-o', output], { cwd: lith });
    return { dir, output };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

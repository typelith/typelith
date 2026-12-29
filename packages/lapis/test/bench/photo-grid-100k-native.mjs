#!/usr/bin/env node
// node packages/lapis/test/bench/photo-grid-100k-native.mjs [--dev|--release] [--lib <lapis liblith.a>] [--runs N]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { buildProgram } from "../../../compiler/test/support/build-program.mjs";

const { values } = parseArgs({ options: {
  dev: { type: 'boolean' }, release: { type: 'boolean' }, lib: { type: 'string' }, runs: { type: 'string', default: '1' },
} });
const lib = values.lib ?? process.env.LITH_LAPIS_ARCHIVE, runs = Number(values.runs);
if (!Number.isInteger(runs) || runs <= 0) throw new Error('expected a positive --runs count');
const lith = resolve(import.meta.dirname, '../../../..');
const fixture = readFileSync(join(lith, 'crates/lapis/tests/fixtures/images/photo.png'), 'base64');
const dir = mkdtempSync(join(tmpdir(), 'lapis-photo-grid-'));
try {
  const project = join(dir, 'tsconfig.json'), output = join(dir, 'photo-grid');
  writeFileSync(project, JSON.stringify({
    extends: join(lith, 'tests/lapis-probe/tsconfig.hello.json'),
    files: [join(import.meta.dirname, 'photo-grid-100k-native.ts')], include: [],
  }));
  buildProgram([values.dev ? '--dev' : '--release',
    ...(lib ? ['--lib', resolve(lib)] : []), '--project', project, '-o', output,], { cwd: lith });
  for (let i = 0; i < runs; i++) execFileSync(output, {
    timeout: 300000, stdio: 'inherit',
    env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference', PHOTO_PNG: fixture },
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}

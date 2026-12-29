#!/usr/bin/env node
// Compiles recycle-list-50k-native.ts with lith (release build by default) against the toolchain prefix and runs
// it headless (LITH_UI_RENDERER=reference). By default runs all three configurations (ungrouped, grouped,
// 3 lanes); --rows / --lanes / --group run that one configuration, --runs N repeats each.
//
// Usage:
//   node packages/lapis/test/bench/recycle-list-50k-native.mjs [--dev|--release] [--lib <lapis liblith.a>] [--runs N] [--rows n] [--lanes n] [--group]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildProgram } from "../../../compiler/test/support/build-program.mjs";

const args = process.argv.slice(2);
let mode = 'release';
let lib = process.env.LITH_LAPIS_ARCHIVE;
let runs = 1;
const custom = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--dev') mode = 'dev';
  else if (a === '--release') mode = 'release';
  else if (a === '--lib') lib = resolve(args[++i]);
  else if (a === '--runs') runs = Number(args[++i]);
  else if (a === '--rows' || a === '--lanes') custom.push(a, args[++i]);
  else if (a === '--group') custom.push(a);
  else throw new Error(`unknown option: ${a}`);
}

const lith = resolve(import.meta.dirname, '../../../..');
const source = join(import.meta.dirname, 'recycle-list-50k-native.ts');
const dir = mkdtempSync(join(tmpdir(), 'lapis-bench-50k-'));
try {
  const project = join(dir, 'tsconfig.json');
  const output = join(dir, `recycle-list-50k-${mode}`);
  writeFileSync(project, JSON.stringify({
    extends: join(lith, 'tests/lapis-probe/tsconfig.hello.json'),
    files: [source],
    include: [],
  }));
  const tBuild0 = performance.now();
  buildProgram(['--' + mode, ...(lib ? ['--lib', lib] : []), '--project', project, '-o', output], { cwd: lith });
  const buildMs = Math.round(performance.now() - tBuild0);
  console.error(`built ${mode} binary in ${buildMs} ms (${output})`);

  const configs = custom.length > 0 ? [custom] : [[], ['--group'], ['--lanes', '3']];

  for (const config of configs) {
    for (let r = 0; r < runs; r++) {
      const out = execFileSync(output, config, {
        encoding: 'utf8',
        timeout: 300000,
        env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference' },
      }).trim();
      console.log(out);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

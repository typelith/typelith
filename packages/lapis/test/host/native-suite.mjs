// Builds one native program that holds several cases (native-cases.ts) and runs each case in a process of its own under its own name:
// a crash, a hang or leftover global state of one case cannot reach another. `names` is written out by the caller and compared with
// what the program holds, so a case can neither vanish from the program nor sit in it without running.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { buildProgramAsync } from "../../../compiler/test/support/build-program.mjs";

const exec = promisify(execFile);
const lith = resolve(import.meta.dirname, '../../../..');

/** Returns `run(args, env)` for tests of the program itself, to be called in a test. */
export function nativeSuite(source, names) {
  const dir = mkdtempSync(join(tmpdir(), 'lapis-native-')), exe = join(dir, 'suite');
  // LITH_UI_WINDOW=0: offscreen, whatever the platform's default is
  const run = (args, env) => exec(exe, args, { timeout: 30000, env: { ...process.env, LITH_UI_WINDOW: '0', LITH_UI_RENDERER: 'reference', ...env } });
  before(async () => {
    // a Lapis app: depends on @lapisui/compiler, whose macro lowers the JSX of @lapisui/primitives
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'lapis-native-suite', private: true, type: 'module',
      dependencies: { '@lapisui/compiler': 'file:' + join(lith, 'packages/lapis-compiler') } }));
    const project = join(dir, 'tsconfig.json');
    writeFileSync(project, JSON.stringify({ extends: join(lith, 'tests/lapis-probe/tsconfig.hello.json'),
      files: [join(import.meta.dirname, source)], include: [] }));
    await buildProgramAsync(['--dev',
      ...(process.env.LITH_LAPIS_ARCHIVE ? ['--lib', process.env.LITH_LAPIS_ARCHIVE] : []), '--project', project, '-o', exe],
      { cwd: lith });
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  test(source + ' holds exactly the cases run here', async () => {
    assert.deepEqual(JSON.parse((await run([])).stdout).sort(), [...names].sort());
  });
  for (const name of names) test(name, async () => { assert.equal((await run([name])).stdout, 'passed ' + name + '\n'); });
  return run;
}

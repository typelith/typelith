// The front end of a first build runs on the main thread, one module after another. What arrives meanwhile, a signal or a file
// event, is handled between two modules and not after the last one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { closedWithin, STOP_GRACE_MS } from './support/process-group.mjs';
import { factoryArchive } from './support/factory-archive.mjs';
import { COLD_START_MS, watchDir } from './support/watch-process.mjs';

const url = path => JSON.stringify(new URL(path, import.meta.url).href);
const MODULES = 40, SIGNAL_AT = 15;

test('a file event and a signal that come while the first build compiles its modules are handled between two of them', { timeout: COLD_START_MS + 60000, skip: process.platform === 'win32' }, async (t) => {
  const dir = watchDir(t, 'lith-watch-between-');
  const main = join(dir, 'main.ts'), names = Array.from({ length: MODULES }, (_, i) => `m${i}`);
  for (const name of names) writeFileSync(join(dir, `${name}.ts`), `export const ${name} = /slow-${name}/;\n`);
  const source = [...names.map(name => `import { ${name} } from "./${name}.js";`), `console.log([${names}].length);`, 'setInterval(() => {}, 1000);\n'].join('\n');
  writeFileSync(main, source);
  // Each regular expression takes 60 ms to check: the modules take 2.4 s together
  const child = spawn(process.execPath, ['--no-warnings', '--import', new URL('../../host-node/src/ts-loader.mjs', import.meta.url).href, '--input-type=module', '-e', `
    import { watch, writeFileSync } from 'node:fs';
    const { createNodeCliHost } = await import(${url('../../host-node/src/cli-host.mjs')});
    const { runCli } = await import(${url('../src/driver/cli.ts')});
    const host = createNodeCliHost(), main = ${JSON.stringify(main)};
    let checked = 0, seen;
    globalThis.RegExp = new Proxy(RegExp, { construct(regExp, [pattern, flags]) {
      if (String(pattern).startsWith('slow-')) {
        checked++;
        // On macOS the watch of a file begins when the event loop runs next: a save in the same turn has no event
        if (checked === 1) watch(main, () => { seen ??= checked; });
        if (checked === 2) writeFileSync(main, ${JSON.stringify(source)} + '// saved\\n');
        if (checked === ${SIGNAL_AT}) process.kill(process.pid, 'SIGTERM');
        for (const end = performance.now() + 60; performance.now() < end;);
      }
      return new regExp(pattern, flags);
    } });
    process.on('exit', () => console.log(JSON.stringify({ seen, checked })));
    await runCli(host, ['watch', '--run', main, '--jobs', '2', '--cache-dir', ${JSON.stringify(join(dir, 'cache'))}]);
  `], { env: { ...process.env, LITH_LIBLITH_A: factoryArchive() }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ended */ } });
  let out = '', err = '';
  child.stdout.on('data', b => { out += b; });
  child.stderr.on('data', b => { err += b; });
  assert.ok(await closedWithin(child, COLD_START_MS + STOP_GRACE_MS), err);
  assert.equal(child.exitCode, 143, err);
  const { seen, checked } = JSON.parse(out.trim().split('\n').at(-1));
  assert.ok(checked <= SIGNAL_AT + 2, `the signal waited for ${checked - SIGNAL_AT} modules`);
  assert.ok(seen <= 5, `the file event came after ${seen} modules`);
});

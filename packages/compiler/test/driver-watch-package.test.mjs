// A package import that finds nothing: installing the package, beside the project or above it, starts a round by itself.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/driver/cli.ts';
import { createNodeCliHost } from '../../host-node/src/cli-host.mjs';
import { packageResource } from '../src/fe/spec/resources.ts';
import { waitForMatch, watchDir } from './support/watch-process.mjs';

// Install after the checker missed the import, before the first probe in the new node_modules directory.
function installAfterGraph(checker, install) {
  const { request } = checker;
  checker.request = async (method, params) => {
    const response = await request.call(checker, method, params);
    if (method === 'lithModuleGraph') {
      checker.request = request;
      install();
    }
    return response;
  };
  return checker;
}

test('check --watch retries when only the declaration for an exported .js appears before subscription', async t => {
  const root = watchDir(t, 'lith-watch-declaration-');
  const pkg = join(root, 'node_modules/pkg');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"name":"pkg","type":"module","exports":"./index.js"}');
  const main = join(root, 'main.ts');
  writeFileSync(main, 'import type { T } from "pkg";\nexport const value: T = 1;\n');
  const host = createNodeCliHost();
  const { openChecker } = host;
  host.openChecker = (...how) => {
    host.openChecker = openChecker;
    return installAfterGraph(openChecker(...how), () => writeFileSync(join(pkg, 'index.d.ts'), 'export type T = number;\n'));
  };
  // No event can arrive for the edit before subscription.
  host.watchSupport.changes = () => ({ close() {}, async *[Symbol.asyncIterator]() {} });
  let out = '', log = '';
  host.stdout = text => { out += text; };
  host.stderr = text => { log += text; };
  const status = await runCli(host, ['check', main, '--watch', '--json', '--jobs', '1', '--cache-dir', join(root, 'cache')]);
  assert.deepEqual(out.trim().split('\n').map(line => JSON.parse(line).status), [1, 0], log);
  assert.match(log, /Cannot find module 'pkg'/);
  assert.equal(status, 0, log);
});

test('check --watch sees a missing package installed above the project, scoped, linked or half written, and nothing else there', { timeout: 240000, skip: process.platform === 'win32' }, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'lith-watch-package-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const manifest = (name, entry) => JSON.stringify({ name, type: 'module', exports: { '.': { types: entry, default: entry } } });
  write('app/package.json', '{"name":"watch-package","type":"module"}');
  write('app/main.ts', 'import { one } from "@up/one";\nimport { two } from "two";\nimport { half } from "half";\nconsole.log(one + two + half);\n');
  write('ready/@up/one/package.json', manifest('@up/one', './index.ts'));
  write('ready/@up/one/index.ts', 'export const one: number = 1;\n');
  write('store/two@1/package.json', manifest('two', './index.ts'));
  write('store/two@1/index.ts', 'export const two: number = 2;\n');
  write('store/half/package.json', JSON.stringify({ name: 'half', type: 'module',
    exports: { '.': { typelith: './alternate.ts', default: './src/lib/index.ts' } } }));
  mkdirSync(join(root, 'store/half/src'));

  const host = createNodeCliHost();
  let changes, out = '', log = '';
  host.stdout = text => { out += text; };
  host.stderr = text => { log += text; };
  let starts = 0, waiting = false;
  const { openChecker } = host;
  host.openChecker = (...how) => {
    const checker = openChecker(...how);
    if (++starts !== 2) return checker;
    return installAfterGraph(checker, () => symlinkSync(join(root, 'store/two@1'), join(root, 'node_modules/two')));
  };
  const { changes: watch } = host.watchSupport;
  const pending = new Set();
  host.watchSupport.changes = dirs => {
    changes = watch(dirs);
    const iterator = changes[Symbol.asyncIterator]();
    return { ...changes, drain() {
      const rest = changes.drain();
      for (const change of rest) pending.delete(change.path);
      return rest;
    }, [Symbol.asyncIterator]: () => ({ async next() {
      waiting = true;
      const step = await iterator.next();
      waiting = false;
      if (!step.done) pending.delete(step.value.path);
      return step;
    } }) };
  };
  /** The packages each round did not find. */
  const rounds = () => out.split('\n').filter(Boolean).map(line => (line.match(/Cannot find module '[^']*'/g) ?? []).map(m => m.slice(20, -1)));
  const settled = async (count) => {
    // The consumer must have processed the whole batch and asked for another, even on a slow build.
    await waitForMatch(() => starts > count || (waiting && pending.size === 0 && rounds().length >= count)
      ? 'ready' : `started=${starts} pending=${[...pending]}\n${out}\n${log}`, /^ready$/, 60000);
    assert.equal(starts, count, `${out}\n${log}`);
    assert.equal(rounds().length, count, `${out}\n${log}`);
    return rounds().at(-1);
  };
  const done = runCli(host, ['check', join(root, 'app/main.ts'), '--watch', '--json', '--jobs', '1', '--cache-dir', join(root, 'cache')]);
  try {
    assert.deepEqual(await settled(1), ['@up/one', 'two', 'half']);
    pending.add(join(root, 'state.json'));
    for (let i = 0; i < 10; i++) {
      pending.add(join(root, `other-${i}.ts`));
      write('state.json', String(i));
      write(`other-${i}.ts`, 'export {};\n');
    }
    await settled(1);
    renameSync(join(root, 'ready'), join(root, 'node_modules'));
    assert.deepEqual(await settled(3), ['half']);
    assert.deepEqual(rounds()[1], ['two', 'half']);
    symlinkSync(join(root, 'store/half'), join(root, 'node_modules/half'));
    assert.deepEqual(await settled(4), ['half']);
    // The rest of the package arrives after its package.json
    write('half-src/index.ts', 'export const half: number = 3;\n');
    renameSync(join(root, 'half-src'), join(root, 'node_modules/half/src/lib'));
    assert.deepEqual(await settled(5), []);
  } finally { changes?.close(); }
  assert.equal(await done, 0, log);
});

test('the search for a package goes up to the root, and stops at the entry an installed one names', () => {
  const sought = (specifier, files) => {
    const seen = [], has = file => { seen.push(file); return Object.hasOwn(files, file); };
    packageResource(specifier, '/w/app', file => has(file) ? files[file] : undefined, has, ['types', 'import']);
    return seen.filter(file => !Object.hasOwn(files, file) && file.includes('/node_modules/'));
  };
  const at = '/w/node_modules/p/package.json', installed = manifest => ({ [at]: JSON.stringify(manifest) });
  assert.deepEqual(sought('p', {}).filter(file => file.endsWith('package.json')), ['/w/app/node_modules/p/package.json', at, '/node_modules/p/package.json']);
  assert.ok(sought('p', installed({ types: './t.d.ts', main: 'lib/m.js' })).includes('/w/node_modules/p/t.d.ts'));
  assert.ok(sought('p', installed({ main: 'lib/m.js' })).includes('/w/node_modules/p/lib/m.js'));
  assert.ok(sought('p', installed({})).includes('/w/node_modules/p/index.ts'));
  assert.ok(sought('p', installed({ exports: { '.': { types: './src/i.ts', default: './i.js' } } })).includes('/w/node_modules/p/src/i.ts'));
  assert.ok(!sought('p', installed({})).some(file => file.startsWith('/node_modules/')), 'the search goes on above an installed package');
});

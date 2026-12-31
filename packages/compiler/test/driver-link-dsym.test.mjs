// MacOS dsymutil fallback (/usr/bin/dsymutil), error reporting, and signal temp-dir cleanup.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dsymutilArgs, link, linkProgram, sayWithoutDsymutil } from '../src/driver/toolchain/link.ts';
import { SYSTEM_DSYMUTIL, resolveToolchain } from '../src/driver/project/prefix.ts';

function tc(dsymutil) {
  return {
    triple: 'arm64-apple-macosx14.0',
    cpu: 'apple-m1',
    features: '',
    liblith: 'l.a',
    allocator: 'a.o',
    linker: 'clang',
    systemLibs: [],
    dsymutil,
  };
}

test('link runs dsymutil on darwin when lineTables is true, and reports missing/failing dsymutil', async () => {
  assert.deepEqual(dsymutilArgs('prog'), ['--accelerator=Apple', 'prog', '-o', 'prog.dSYM']);
  const ran = [];
  const okHost = { platform: 'darwin', runTool: async (cmd, args) => { ran.push([cmd, args]); return { status: 0, stdout: '', stderr: '' }; } };
  await link(okHost, tc('dsymutil'), ['x.o'], 'prog', [], true);
  assert.equal(ran.length, 2);
  assert.equal(ran[1][0], 'dsymutil');
  assert.deepEqual(ran[1][1], ['--accelerator=Apple', 'prog', '-o', 'prog.dSYM']);

  const missingHost = { platform: 'darwin', runTool: async () => ({ status: 0, stdout: '', stderr: '' }) };
  await assert.rejects(link(missingHost, tc(undefined), ['x.o'], 'prog', [], true), /dsymutil/);

  const failing = { platform: 'darwin', runTool: async (cmd) => ({ status: cmd === 'dsymutil' ? 3 : 0, stdout: '', stderr: 'boom' }) };
  await assert.rejects(link(failing, tc('dsymutil'), ['x.o'], 'prog', [], true), /dsymutil failed.*3[\s\S]*boom/);
});

test('objects in a directory that goes away have no path in the program, and dsymutil finds them', async () => {
  const run = async (tempDir, platform = 'darwin') => {
    const ran = [];
    const host = { platform, runTool: async (cmd, args, cwd) => { ran.push([cmd, args.join(' '), cwd]); return { status: 0, stdout: '', stderr: '' }; }, removeDir() {} };
    const over = platform === 'linux' ? { triple: 'aarch64-unknown-linux-gnu' } : {};
    await linkProgram(host, { ...tc('dsymutil'), platform, ...over }, ['/tmp/a,b/x.o'], '/out/prog', [], true, undefined, undefined, tempDir);
    return ran;
  };
  const [[, args], [tool, , cwd]] = await run('/tmp/a,b');
  assert.match(args, /-Xlinker -oso_prefix -Xlinker \/tmp\/a,b\/$/);
  assert.deepEqual([tool, cwd], ['dsymutil', '/tmp/a,b']);
  // A directory that the user keeps stays in the debug map, and only Apple's linkers have the option
  assert.doesNotMatch((await run(undefined))[0][1], /oso_prefix/);
  assert.doesNotMatch((await run('/tmp/a', 'linux'))[0][1], /oso_prefix/);
});

test('a build that writes no dSYM removes the one an older build left', async () => {
  const removed = async (dsymutil, lineTables, platform = 'darwin') => {
    const gone = [];
    const host = { platform, runTool: async () => ({ status: 0, stdout: '', stderr: '' }), removeDir: path => { gone.push(path); } };
    await linkProgram(host, { ...tc(dsymutil), platform }, ['x.o'], 'prog', [], lineTables);
    return gone;
  };
  assert.deepEqual(await removed(undefined, true), ['prog.dSYM']);
  assert.deepEqual(await removed('dsymutil', false), ['prog.dSYM']);
  assert.deepEqual(await removed('dsymutil', true), []);
  assert.deepEqual(await removed(undefined, true, 'linux'), []);
});

test('what dsymutil warns of is printed, and so is that there is none', async () => {
  const said = [];
  const host = { platform: 'darwin', removeDir() {}, stderr: text => { said.push(text); },
    runTool: async cmd => ({ status: 0, stdout: '', stderr: cmd === 'dsymutil' ? 'warning: unable to open x.o\n' : 'of the linker' }) };
  const build = lineTables => linkProgram(host, { ...tc('dsymutil'), platform: 'darwin' }, ['x.o'], 'prog', [], lineTables);
  await build(true);
  assert.deepEqual(said.splice(0), ['warning: unable to open x.o\n']);
  await build(false);
  assert.deepEqual(said, []);
  for (const [platform, dsymutil] of [['darwin', 'dsymutil'], ['linux', undefined]]) sayWithoutDsymutil(host, { ...tc(dsymutil), platform });
  assert.deepEqual(said, []);
  sayWithoutDsymutil(host, { ...tc(undefined), platform: 'darwin' });
  assert.match(said.join(''), /^lith: warning: there is no dsymutil.*--no-line-tables\n$/);
});

test('macOS falls back to /usr/bin/dsymutil when the prefix has none', () => {
  const host = (platform, present) => ({
    platform, arch: 'arm64', env: () => undefined, join: (...p) => p.join('/'), exists: (p) => present.includes(p),
  });
  const over = { liblith: 'l.a', allocator: 'a.o', linker: 'clang' };
  const base = ['l.a', 'a.o', 'clang'];
  assert.equal(resolveToolchain(host('darwin', [...base, SYSTEM_DSYMUTIL]), 'arm64-apple-macosx14.0', over).dsymutil, SYSTEM_DSYMUTIL);
  assert.equal(resolveToolchain(host('darwin', [...base, SYSTEM_DSYMUTIL, 'mine']), 'arm64-apple-macosx14.0', { ...over, dsymutil: 'mine' }).dsymutil, 'mine', 'explicit override wins');
  assert.equal(resolveToolchain(host('darwin', base), 'arm64-apple-macosx14.0', over).dsymutil, undefined);
  assert.equal(resolveToolchain(host('linux', [...base, SYSTEM_DSYMUTIL]), 'aarch64-unknown-linux-gnu', over).dsymutil, undefined);
});

test('an interrupted CLI removes the temporary directories it made, .dSYM bundles included', async () => {
  const { spawn } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const { once } = await import('node:events');
  const loader = new URL('../../host-node/src/ts-loader.mjs', import.meta.url).href;
  const cliHost = new URL('../../host-node/src/cli-host.mjs', import.meta.url).href;
  const child = spawn(process.execPath, ['--no-warnings', '--import', loader, '--input-type=module', '-e', `
    import { mkdirSync } from 'node:fs';
    const { createNodeCliHost } = await import(${JSON.stringify(cliHost)});
    const dir = createNodeCliHost().makeTempDir('lith-run-');
    mkdirSync(dir + '/prog.dSYM/Contents', { recursive: true });
    console.log(dir);
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await once(child.stdout, 'data');
  const dir = line.toString().trim();
  assert.ok(existsSync(dir + '/prog.dSYM'));
  child.kill('SIGTERM');
  const [code] = await once(child, 'close');
  assert.equal(code, 143);
  assert.equal(existsSync(dir), false);
});

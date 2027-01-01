// The macro programs that a toolchain comes with (<prefix>/lib/lith/cache): made by one installation, they have to serve every other one.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { COLD_START_MS } from './support/watch-process.mjs';
import { nativeLith } from '../../../tools/lib/native-lith.mjs';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lith-toolchain-cache-')));
after(() => rmSync(root, { recursive: true, force: true }));
const MACROS = 'lith-tier0/v3/cur/macro';

/** The toolchain of the checkout at another place, as a release has it: the sources are copies without tests, what is large stays a link. */
function install(dir) {
  const from = join(nativeLith(), '../..');
  mkdirSync(join(dir, 'lib/lith'), { recursive: true });
  for (const name of readdirSync(from)) if (name !== 'lib') symlinkSync(join(from, name), join(dir, name));
  for (const name of readdirSync(join(from, 'lib'))) if (name !== 'lith') symlinkSync(join(from, 'lib', name), join(dir, 'lib', name));
  for (const name of readdirSync(join(from, 'lib/lith'))) {
    const source = realpathSync(join(from, 'lib/lith', name)), to = join(dir, 'lib/lith', name);
    if (!['std', 'compiler', 'tsconfig'].includes(name)) symlinkSync(source, to);
    else cpSync(source, to, { recursive: true, dereference: true, filter: path => !['node_modules', 'test'].some(skip => path.startsWith(join(source, skip))) });
  }
  return dir;
}

/** Builds and runs `text` as the user of `home`; gives how the macro programs came in: `cold` was compiled, `warm` was loaded. */
async function build(prefix, home, project, jobs, text) {
  for (const dir of [home, project]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(project, 'package.json'), '{"name":"app","type":"module"}');
  writeFileSync(join(project, 'tsconfig.json'), JSON.stringify({
    extends: join(prefix, 'lib/lith/tsconfig/tsconfig.json'), compilerOptions: { lib: ['esnext', 'lith.web', 'lith', 'lith.ffi'] }, files: ['main.ts'],
  }));
  writeFileSync(join(project, 'main.ts'), text);
  const run = (command, args, env) => new Promise((resolve, reject) => execFile(command, args, { env, cwd: project, maxBuffer: 16 << 20 },
    (error, stdout, stderr) => error === null ? resolve({ stdout, stderr }) : reject(new Error(stderr, { cause: error }))));
  const { stderr } = await run(nativeLith(), ['build', 'main.ts', '--jobs', String(jobs), '-o', join(project, 'app')],
    { ...process.env, HOME: home, LITH_HOME: prefix, LITH_CACHE_DIR: join(home, 'cache'), LITH_TIMING: '1' });
  const { stdout } = await run(join(project, 'app'), [], process.env);
  return { stdout, macros: [...stderr.matchAll(/^macro timing \((cold|warm)\)/gm)].map(m => m[1]) };
}
const JSON_TEXT = 'interface P { name: string }\nconsole.log(JSON.parse<P>(\'{"name":"json"}\').name);\n';
const SERDE_TEXT = 'import { decode, json } from "lith:serde";\ninterface Q { size: number }\nconsole.log(decode<Q>(json, \'{"size":3}\').size);\n';
const FFI_TEXT = 'import { dlopen } from "lith:ffi";\nconst open = (path: string): number => dlopen(path, { f: { arguments: ["int32"], return: "int32" } }).functions.f(1);\nconsole.log(Math.random() > 2 ? open("") : "ffi");\n';
const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => join(e.parentPath, e.name)).sort();
const contents = dir => files(dir).map(file => [file, readFileSync(file).toString('latin1')]);

describe('the macro programs of a toolchain', { skip: process.platform === 'win32' && 'requires Linux or macOS: no macro library has run on Windows' }, () => {
  const first = join(root, 'first'), maker = join(root, 'maker');
  const second = join(root, 'elsewhere/and/deeper/second'), shipped = join(second, 'lib/lith/cache', MACROS);

  test('a toolchain that came with none compiles them', { timeout: COLD_START_MS * 2 }, async () => {
    install(first);
    assert.deepEqual(await build(first, maker, join(root, 'made'), 4, JSON_TEXT), { stdout: 'json\n', macros: ['cold'] });
  });

  test('another installation, user, project and number of jobs load them, and write none', { timeout: COLD_START_MS * 2 }, async () => {
    install(second);
    cpSync(join(maker, 'cache', MACROS), shipped, { recursive: true });
    const before = contents(shipped), user = join(root, 'homes/user');
    assert.deepEqual(await build(second, user, join(root, 'homes/user/work/of/mine'), 1, SERDE_TEXT), { stdout: '3\n', macros: ['warm'] });
    assert.deepEqual(await build(second, user, join(root, 'homes/user/work/ffi'), 1, FFI_TEXT + JSON_TEXT), { stdout: 'ffi\njson\n', macros: ['warm'] }, 'each has all macros of the library');
    assert.ok(!readdirSync(join(user, 'cache/lith-tier0/v3/cur')).includes('macro'), 'the cache of the user has no copy');
    assert.deepEqual(contents(shipped), before);
  });

  test('a library that is not what was linked is not loaded', { timeout: COLD_START_MS * 2 }, async () => {
    const [library] = files(shipped).filter(file => file.endsWith('.so')), bytes = readFileSync(library);
    bytes[bytes.length >> 1] ^= 1;
    writeFileSync(library, bytes);
    // the objects of the first test save the time; the macro programs of that user are away
    rmSync(join(maker, 'cache', MACROS), { recursive: true });
    const app = join(root, 'again');
    assert.deepEqual(await build(second, maker, app, 4, JSON_TEXT), { stdout: 'json\n', macros: ['cold'] });
    assert.deepEqual(await build(second, maker, app, 4, SERDE_TEXT), { stdout: '3\n', macros: ['warm'] }, 'the cache of the user has it now');
  });
});

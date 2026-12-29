// Typing into a real X11 window while the program is busy: every key ends in the field that has the focus once the
// input before it is done, in order (lapis-host `edit_route`). Linux only; needs Xvfb and the Lapis archive.
//
//   node tests/lapis-probe/linux-window/typing-e2e.mjs [--seed 1] [--seeds 20]   20 random runs, seeds 1 to 20
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { lapisArchive } from '../archive.mjs';
import { startXvfb } from './xvfb.mjs';
import { X11 } from './x11.mjs';
import { buildProgram } from "../../../packages/compiler/test/support/build-program.mjs";

const { values: opts } = parseArgs({ options: { seed: { type: 'string', default: '1' }, seeds: { type: 'string', default: '1' } } });
const here = import.meta.dirname;
if (process.platform !== 'linux' || spawnSync('Xvfb', ['-help'], { stdio: 'ignore' }).error || !existsSync(lapisArchive)) {
  console.log('NOT RUN  needs Linux, Xvfb and the Lapis archive');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'lith-typing-'));
const exe = join(work, 'typing');
buildProgram(['--project', join(here, 'typing.tsconfig.json'), '-o', exe], { cwd: here });

/** Runs the program, lets `act` type, and returns the texts of its fields. */
async function run(display, act) {
  const dir = mkdtempSync(join(work, 'run-'));
  const child = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: display, LITH_LINUX_DISPLAY: 'x11', LITH_UI_WINDOW: '1', LITH_UI_GPU: '0', XMODIFIERS: '', LITH_E2E_OUT: dir } });
  let stderr = '', docs;
  child.stderr.on('data', d => { stderr += d; });
  const ready = new Promise(done => createInterface({ input: child.stdout }).on('line', l => {
    if (l === 'ready') done();
    if (l.startsWith('docs ')) docs = JSON.parse(l.slice(5));
  }));
  const exit = once(child, 'exit');
  const x = await X11.open(display);
  try {
    await Promise.race([ready, exit.then(() => { throw new Error('the program ended\n' + stderr); })]);
    await sleep(300);
    // No window manager: the keyboard follows the pointer.
    await x.inputFocus(1);
    await act(x, i => x.click(8 + 24 * i + 12, 20));
    await sleep(500);
    writeFileSync(join(dir, 'stop'), '');
    await Promise.race([exit, sleep(90000).then(() => { throw new Error('the program does not answer\n' + stderr); })]);
    assert.ok(docs, 'the program ended early\n' + stderr);
    return docs;
  } finally {
    x.close();
    if (child.exitCode === null) child.kill();
  }
}

let failed = 0;
async function test(name, body) {
  try {
    await body();
    console.log('PASS    ' + name);
  } catch (e) {
    failed++;
    console.log(`FAIL    ${name}\n${e.stack ?? e}`);
  }
}

const { xvfb, display } = await startXvfb();
try {
  await test('5 s busy: a new field, Enter, a click', async () => {
    const docs = await run(display, async (x, click) => {
      await click(0);
      await x.keys([...'ab', 'C-j', ...'cd', 'C-n', ...'ef', 'Return', 'g']);
      await click(0);
      await x.keys([...'hi']);
      await sleep(5500);
    });
    assert.deepEqual(docs, [[1, 'abcdhi'], [2, 'ef\ng']]);
  });
  await test('the field goes away while keys wait', async () => {
    const docs = await run(display, async (x, click) => {
      await click(0);
      await x.keys([...'a', 'C-n', 'b', 'C-j', 'c', 'C-w', ...'de']);
      await sleep(5500);
    });
    assert.deepEqual(docs, [[1, 'ade']]);
  });
  await test('an open dialog and a lost keyboard focus do not keep the keys', async () => {
    const docs = await run(display, async (x, click) => {
      await click(0);
      await x.keys(['a', 'C-o', 'b', 'C-k', 'c']);
      await x.inputFocus(0);
      await x.inputFocus(1);
      await x.keys(['d']);
    });
    assert.deepEqual(docs, [[1, 'abcd']]);
  });
  // A window nobody sees draws no frames; the program must still answer for its input.
  await test('a covered window', async () => {
    const docs = await run(display, async (x, click) => {
      await click(0);
      const [window] = await x.children(x.root);
      await x.inputFocus(window);
      const cover = await x.cover();
      await sleep(1000);
      await x.keys([...'ab', 'Return', ...'cd', 'C-n', ...'ef']);
      await sleep(1000);
      await x.keys(['C-k', ...'gh', 'C-j', ...'ij']);
      await sleep(5500);
      assert.ok(await x.mapped(cover));
    });
    assert.deepEqual(docs, [[1, 'ab\ncd'], [2, 'efghij']]);
  });
  await test('a window that is minimized while keys wait, and comes back', async () => {
    const docs = await run(display, async (x, click) => {
      await click(0);
      const [window] = await x.children(x.root);
      await x.keys(['a', 'C-j', 'b', 'C-n', 'c']);
      await x.unmap(window);
      await sleep(6000);
      await x.map(window);
      await sleep(200);
      await x.inputFocus(window);
      await x.keys(['d', 'Return', 'e']);
    });
    assert.deepEqual(docs, [[1, 'ab'], [2, 'cd\ne']]);
  });
  for (let seed = +opts.seed; seed < +opts.seed + +opts.seeds; seed++) await test(`200 random steps, seed ${seed}`, async () => {
    let s = BigInt(seed) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn;
    const dice = n => { s ^= s << 13n & 0xffffffffffffffffn; s ^= s >> 7n; s ^= s << 17n & 0xffffffffffffffffn; return Number(s % BigInt(n)); };
    const meant = [''];
    let at = 0;
    const docs = await run(display, async (x, click) => {
      await click(0);
      for (let i = 0; i < 200; i++) {
        const what = dice(12);
        if (what === 0 && meant.length < 12) { await x.keys(['C-n']); at = meant.push('') - 1; }
        else if (what < 3) { at = dice(meant.length); await click(at); }
        else if (what < 5) await x.keys(['C-k']);
        else if (what === 5) { await x.keys(['Return']); meant[at] += '\n'; }
        else { await x.keys([...`${i},`]); meant[at] += `${i},`; }
        if (dice(4) === 0) await sleep(dice(90));
      }
    });
    assert.deepEqual(docs, meant.map((t, i) => [i + 1, t]));
  });
} finally {
  xvfb.kill();
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

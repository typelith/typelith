// Letters, arrows, Tab, Backspace and Enter, typed at once into an editor in a real X11 window whose thread is busy for
// 200 ms at a time: the document ends as if each key had waited for the one before it. Linux only; needs Xvfb and the
// Lapis archive.
//
//   node tests/lapis-probe/linux-window/rich-e2e.mjs [--seed 1] [--seeds 4] [--steps 60] | [--keys 'a Left b']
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

const { values: opts } = parseArgs({ options: { seed: { type: 'string', default: '1' }, seeds: { type: 'string', default: '4' }, steps: { type: 'string', default: '60' }, keys: { type: 'string' } } });
const here = import.meta.dirname;
if (process.platform !== 'linux' || spawnSync('Xvfb', ['-help'], { stdio: 'ignore' }).error || !existsSync(lapisArchive)) {
  console.log('NOT RUN  needs Linux, Xvfb and the Lapis archive');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'lith-rich-'));
const exe = join(work, 'rich');
buildProgram(['--project', join(here, 'rich.tsconfig.json'), '-o', exe], { cwd: here });

let stderr = '';
/** The document after `keys`; `wait`: after each of them. */
async function run(display, keys, wait, first = []) {
  const dir = mkdtempSync(join(work, 'run-'));
  const child = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: display, LITH_LINUX_DISPLAY: 'x11', LITH_UI_WINDOW: '1', LITH_UI_GPU: '0', XMODIFIERS: '', LITH_E2E_OUT: dir } });
  let doc;
  stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  const ready = new Promise(done => createInterface({ input: child.stdout }).on('line', l => {
    if (l === 'ready') done();
    if (l.startsWith('doc ')) doc = JSON.parse(l.slice(4));
  }));
  const exit = once(child, 'exit');
  const x = await X11.open(display);
  try {
    await Promise.race([ready, exit.then(() => { throw new Error('the program ended\n' + stderr); })]);
    await sleep(300);
    await x.inputFocus(1);
    for (const k of first) { await x.keys([k]); await sleep(70); }
    for (const k of keys) {
      const at = /^click:(\d+),(\d+)$/.exec(k);
      if (at) await x.click(+at[1], +at[2]); else await x.keys([k]);
      if (wait) await sleep(wait);
    }
    await sleep(300);
    writeFileSync(join(dir, 'stop'), '');
    await Promise.race([exit, sleep(60000).then(() => { throw new Error('the program does not answer\n' + stderr); })]);
    assert.ok(doc, 'the program ended early\n' + stderr);
    return doc;
  } finally {
    x.close();
    if (child.exitCode === null) child.kill();
  }
}

let failed = 0;
async function test(name, keys) {
  try {
    const slow = await run(display, keys.filter(k => k !== 'C-k'), 70);
    assert.deepEqual(await run(display, keys, 0), slow);
    console.log('PASS    ' + name + '  ' + JSON.stringify(slow));
  } catch (e) {
    failed++;
    console.log(`FAIL    ${name}\n${keys.join(' ')}\n${e.stack ?? e}`);
  }
}

const { xvfb, display } = await startXvfb();
try {
  if (opts.keys) await test('these keys', opts.keys.split(' ')); else {
  await test('text, an arrow, text', ['C-k', ...'two', 'Left', ...'x', 'S-Left', ...'y']);
  // The key has to wait for the lines too, not only for the text.
  await test('a letter in a cell, then down a line', ['Right', 'Down', 'c', 'Down']);
  await test('a line break, Tab and arrows in cells', ['Down', 'C-k', ...'one', 'Return', ...'two', 'Tab', ...'hello', 'Left', 'Left', 'Left', 'Return', ...'zz']);
  {
    // Lines above the press come in while it waits: it is where the user saw it.
    const first = ["a", "a", "Return", "b", "b", "Return", "c", "c", "Up", "Up"];
    let y = 14;
    while (y < 200 && !(await run(display, [`click:200,${y}`, "x"], 70, first))[0].includes("|ccx|")) y += 14;
    const [text] = await run(display, ["C-k", "Return", "Return", "d", `click:200,${y}`, "x"], 0, first);
    const ok = y < 200 && text.includes("|ccx|") && text.includes("d");
    console.log(`${ok ? "PASS" : "FAIL"}    a press while lines above it come in, y ${y}  ${text}`);
    if (!ok) failed++;
    // The wait has an end, and nothing is lost.
    process.env.LITH_E2E_STUCK = 'o';
    const [stuck] = await run(display, ["o", "n", "e", "Left", "t", "w", "o"], 0);
    delete process.env.LITH_E2E_STUCK;
    const all = [..."onetwo"].every(c => stuck.includes(c)) && stuck.replace(/[^a-z]/g, "").length === 6 && stderr.includes('did not take typed text');
    console.log(`${all ? "PASS" : "FAIL"}    a thread that is stuck for 12 s loses nothing  ${stuck}${all ? "" : "\n" + stderr}`);
    if (!all) failed++;
  }
  for (let seed = +opts.seed; seed < +opts.seed + +opts.seeds; seed++) {
    let s = BigInt(seed) * 0x9e3779b97f4a7c15n & 0xffffffffffffffffn;
    const dice = n => { s ^= s << 13n & 0xffffffffffffffffn; s ^= s >> 7n; s ^= s << 17n & 0xffffffffffffffffn; return Number(s % BigInt(n)); };
    const keys = [];
    for (let i = 0; i < +opts.steps; i++) {
      const what = dice(20);
      if (what < 2) keys.push('C-k');
      else if (what < 9) keys.push(['Left', 'Left', 'Right', 'Up', 'Down', 'S-Left', 'End'][what - 2]);
      else if (what < 11) keys.push('Tab');
      else if (what === 11) keys.push('BackSpace');
      else if (what === 12) keys.push('Return');
      else keys.push('abcdefghij'[i % 10]);
    }
    await test(`random keys, seed ${seed}`, keys);
  }
  }
} finally {
  xvfb.kill();
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

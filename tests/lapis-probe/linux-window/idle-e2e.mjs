// A real X11 window in which nothing happens until one timer fires: what the timer starts must be shown, an endless animation must
// go on by itself, and before and after that the window must rest. Linux only; needs Xvfb and the Lapis archive.
//
//   node tests/lapis-probe/linux-window/idle-e2e.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { lapisArchive } from '../archive.mjs';
import { startXvfb } from './xvfb.mjs';
import { X11 } from './x11.mjs';
import { buildProgram } from "../../../packages/compiler/test/support/build-program.mjs";

const here = import.meta.dirname;
if (process.platform !== 'linux' || spawnSync('Xvfb', ['-help'], { stdio: 'ignore' }).error || !existsSync(lapisArchive)) {
  console.log('NOT RUN  needs Linux, Xvfb and the Lapis archive');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'lith-idle-'));
const exe = join(work, 'idle');
buildProgram(['--project', join(here, 'idle.tsconfig.json'), '-o', exe], { cwd: here });

/** Runs one case; `look(p)` gets the window's pixels, the lines printed so far and the number of frames the compositor drew. */
async function run(display, which, look) {
  const dir = mkdtempSync(join(work, 'run-')), lines = [];
  const child = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: display, LITH_LINUX_DISPLAY: 'x11', LITH_UI_WINDOW: '1', LITH_UI_GPU: '0', LITH_UI_DEBUG: 'perf', LITH_E2E_OUT: dir, LITH_E2E_CASE: which } });
  let frames = 0, stderr = '';
  createInterface({ input: child.stderr }).on('line', l => { if (l.startsWith('perf frame')) frames++; else stderr += l + '\n'; });
  const start = new Promise(done => createInterface({ input: child.stdout }).on('line', l => { lines.push(l); if (l === 'start') done(); }));
  const exit = once(child, 'exit');
  const x = await X11.open(display);
  try {
    await sleep(1000);
    const [window] = await x.children(x.root);
    const p = {
      x, window,
      start: Promise.race([start, exit.then(() => { throw new Error('the program ended\n' + stderr); })]),
      done: () => lines.includes('done'),
      async red(px, py) { return (await x.image(window, px, py, 1, 1)).rgb[0]; },
      async green(px, py) { return (await x.image(window, px, py, 1, 1)).rgb[1]; },
      /** How often the compositor's thread went to sleep. */
      sleeps() {
        const task = `/proc/${child.pid}/task`;
        const thread = readdirSync(task).find(t => readFileSync(`${task}/${t}/comm`, 'utf8').trim() === 'lith-compositor');
        return Number(/^voluntary_ctxt_switches:\s*(\d+)/m.exec(readFileSync(`${task}/${thread}/status`, 'utf8'))[1]);
      },
      async framesIn(ms) { const from = frames; await sleep(ms); return frames - from; },
    };
    await look(p);
    writeFileSync(join(dir, 'stop'), '');
    await Promise.race([exit, sleep(5000).then(() => { throw new Error('the program does not end\n' + stderr); })]);
  } finally {
    x.close();
    if (child.exitCode === null) child.kill();
  }
}

let failed = 0;
async function test(name, display, which, look) {
  try {
    await run(display, which, look);
    console.log('PASS    ' + name);
  } catch (e) {
    failed++;
    console.log(`FAIL    ${name}\n${e.stack ?? e}`);
  }
}
// A window at rest draws nothing, but for the odd frame that something else asked for, and its thread sleeps.
const rests = async p => {
  await sleep(200);
  const from = p.sleeps(), frames = await p.framesIn(1000), wakes = p.sleeps() - from;
  console.log(`        at rest: ${frames} frames, ${wakes} wakes in a second`);
  assert.ok(frames <= 3, `${frames} frames in a second at rest`);
  assert.ok(wakes <= 6, `the compositor's thread woke ${wakes} times in a second at rest`);
};

const { xvfb, display } = await startXvfb();
try {
  await test('an animation that a timer starts moves and ends', display, 'animate', async p => {
    await p.start;
    await sleep(700);
    assert.ok(p.done(), 'animateTo did not resolve');
    assert.equal(await p.green(5, 20), 255, 'the box has left');
    assert.ok(await p.green(120, 20) < 120, 'the box has arrived');
    await rests(p);
  });
  await test('a value that a timer sets is shown', display, 'set', async p => {
    await p.start;
    await sleep(300);
    assert.ok(await p.green(120, 20) < 120);
    await rests(p);
  });
  await test('a list that a timer scrolls is scrolled', display, 'scroll', async p => {
    assert.equal(await p.red(20, 180), 255);
    await p.start;
    await sleep(300);
    assert.equal(await p.red(20, 180), 0);
    await rests(p);
  });
  await test('an animation that nobody sees ends when it should', display, 'animate', async p => {
    await p.x.unmap(p.window);
    await p.start;
    assert.equal(await p.framesIn(700), 0, 'drawn while minimized');
    assert.ok(p.done(), 'animateTo did not resolve while the window was minimized');
    await rests(p);
    await p.x.map(p.window);
    await sleep(300);
    assert.ok(await p.green(120, 20) < 120, 'the box has arrived');
    await rests(p);
  });
  await test('an endless animation is not drawn while nobody sees the window', display, 'hidden', async p => {
    const { x, window } = p;
    const drawn = async () => { await sleep(100); return p.framesIn(300); };
    assert.ok(await drawn() > 5);
    const cover = await x.cover();
    assert.equal(await drawn(), 0, 'covered;');
    await x.destroy(cover);
    assert.ok(await drawn() > 5, 'uncovered');
    await x.unmap(window);
    assert.equal(await drawn(), 0, 'minimized;');
    await x.map(window);
    assert.ok(await drawn() > 5, 'back');
    // It goes on where the time is, not where it was left: a whole period (2 s) later it looks the same, though nobody saw most of it.
    let before = await p.red(20, 100), then, at;
    for (;;) {
      await sleep(10);
      then = await p.red(20, 100);
      at = performance.now();
      if (then > before && then > 50 && then < 80) break;
      before = then;
    }
    await x.unmap(window);
    await rests(p);
    await sleep(400);
    await x.map(window);
    await sleep(2000 - (performance.now() - at));
    const now = await p.red(20, 100);
    assert.ok(Math.abs(now - then) < 20, `${now} after a period, ${then} before`);
    await p.start;
    await sleep(300);
    await rests(p);
    // At rest, what is uncovered is there again: with one frame.
    await x.unmap(window);
    await sleep(200);
    const shown = p.framesIn(300);
    await x.map(window);
    assert.equal(await shown, 1, 'uncovered at rest;');
    assert.ok(await p.green(5, 20) < 120, 'the red box is there');
  });
  await test('an endless animation alone goes on, and the window rests after it', display, 'pulse', async p => {
    const seen = [];
    const drawn = p.framesIn(1000);
    for (let i = 0; i < 5; i++) { seen.push(await p.red(20, 100)); await sleep(200); }
    assert.ok(await drawn > 20, `${await drawn} frames in a second of an animation`);
    assert.ok(new Set(seen).size >= 4, 'the same picture: ' + seen);
    await p.start;
    await sleep(300);
    assert.equal(await p.red(20, 100), 255, 'it is gone');
    await rests(p);
  });
} finally {
  xvfb.kill();
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

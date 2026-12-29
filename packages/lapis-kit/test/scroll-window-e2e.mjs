// The scrollbar of a ScrollArea in a real X11 window, under a real pointer. Linux only; needs Xvfb and the Lapis archive.
//
//   node packages/lapis-kit/test/scroll-window-e2e.mjs [program built before]
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { lapisArchive } from '../../../tests/lapis-probe/archive.mjs';
import { startXvfb } from '../../../tests/lapis-probe/linux-window/xvfb.mjs';
import { X11 } from '../../../tests/lapis-probe/linux-window/x11.mjs';
import { project } from './consumer.mjs';
import { buildProgram } from "../../compiler/test/support/build-program.mjs";

if (process.platform !== 'linux' || spawnSync('Xvfb', ['-help'], { stdio: 'ignore' }).error || !(process.argv[2] || existsSync(lapisArchive))) {
  console.log('NOT RUN  needs Linux, Xvfb and the Lapis archive');
  process.exit(2);
}
const work = mkdtempSync(join(tmpdir(), 'lith-scroll-')), exe = process.argv[2] ? resolve(process.argv[2]) : join(work, 'scroll');
if (!process.argv[2]) {
  buildProgram(['--project', join(project, 'tsconfig.scroll-window.json'), '-o', exe], { cwd: project });
}
const { xvfb, display } = await startXvfb();
const child = spawn(exe, [], { stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: display, LITH_LINUX_DISPLAY: 'x11', LITH_UI_WINDOW: '1', LITH_UI_GPU: '0', LITH_E2E_OUT: work } });
const exit = once(child, 'exit'), x = await X11.open(display);
let at = 0, pressed = 0;
createInterface({ input: child.stdout }).on('line', l => { if (l.startsWith('at ')) at = Number(l.slice(3)); else if (l === 'content pressed') pressed++; });

const LEFT = 1, WHEEL_DOWN = 5;
const move = async (px, py) => { await x.fake(6, 0, px, py); await x.sync(); };
const button = async (down, which = LEFT) => { await x.fake(down ? 4 : 5, which); await x.sync(); };
const click = async (which = LEFT) => { await button(true, which); await button(false, which); };
async function until(what, read, timeout = 5000) {
  const end = performance.now() + timeout;
  do {
    if (child.exitCode !== null || child.signalCode) throw new Error('window closed before ' + what);
    const seen = await read();
    if (seen) return seen;
    await sleep(20);
  } while (performance.now() < end);
  throw new Error(`timeout waiting for ${what} (at ${at}, content presses ${pressed})`);
}
let failed = 0;
const step = async (name, body) => {
  try { await body(); console.log('PASS    ' + name); } catch (e) { failed++; console.log(`FAIL    ${name}\n${e.stack ?? e}`); }
};
try {
  const edge = 356;
  const window = await until('a painted scroll window', async () => {
    for (const id of await x.children(x.root)) {
      if (!await x.mapped(id)) continue;
      const { width, height } = await x.geometry(id);
      if (width === 360 && height === 240 && (await x.image(id, 10, 10, 1, 1)).rgb[0] >= 250) return id;
    }
  }, 30000);
  /** The thumb: how wide it is, and where it begins and ends. */
  const thumb = async () => {
    const { rgb } = await x.image(window, 340, 0, 20, 240), dark = (px, py) => rgb[3 * (py * 20 + px)] < 250;
    const rows = Array.from({ length: 240 }, (_, y) => y).filter(y => dark(18, y));
    if (rows.length === 0) return { width: 0 };
    const middle = rows[rows.length >> 1];
    return { width: Array.from({ length: 20 }, (_, px) => px).filter(px => dark(px, middle)).length, top: rows[0], bottom: rows.at(-1) };
  };
  const widthIs = width => until('thumb width ' + width, async () => (await thumb()).width === width);
  await step('at rest there is none', async () => { await move(100, 100); await widthIs(0); });
  await step('the wheel shows it, thin', async () => {
    let next = 0;
    await until('scroll and a thin thumb', async () => {
      if (at > 0 && (await thumb()).width === 4) return true;
      // If the probe was descheduled through the entire fade, produce a fresh wheel event.
      if (performance.now() >= next) {
        next = performance.now() + 1200;
        await click(WHEEL_DOWN);
      }
    });
  });
  await step('it fades out by itself', () => widthIs(0));
  await step('it is wide under the pointer, and stays', async () => {
    await move(edge, 200);
    await widthIs(8);
    const start = performance.now();
    await until('hover through the fade interval', async () => {
      assert.equal((await thumb()).width, 8);
      return performance.now() - start >= 1700;
    });
  });
  await step('a press before or behind the thumb turns a page, each time', async () => {
    const from = at, seen = [];
    for (const dir of [1, 1, -1, -1]) {
      const before = at, target = before + dir * 240 * 7 / 8;
      // The area has round corners, and a press outside of them is not on it.
      await move(edge, dir > 0 ? 230 : 10);
      await click();
      // 50 rows of 40 pixels. The thumb is proportional here, above its minimum size.
      const top = target * 240 / (50 * 40);
      await until('page to ' + target, async () => at === target && Math.abs((await thumb()).top - top) <= 1);
      seen.push(at - before);
    }
    console.log('        pages ' + seen.join(' '));
    assert.ok(seen[0] > 150 && seen[0] <= 240, 'a page');
    assert.deepEqual(seen, [seen[0], seen[0], -seen[0], -seen[0]]);
    assert.equal(at, from);
  });
  await step('a drag follows the pointer, also outside the window, and ends where it is let go there', async () => {
    const { top, bottom } = await thumb(), grip = (top + bottom) >> 1, from = at;
    await move(edge, grip);
    await button(true);
    for (let y = grip; y <= grip + 80; y += 8) await move(edge, y);
    await until('drag by 80', async () => at > from + 400 && Math.abs((await thumb()).top - top - 80) <= 1);
    const inside = at, there = await thumb();
    assert.ok(inside > from + 400, `${from} to ${inside}`);
    assert.ok(Math.abs(there.top - top - 80) <= 1, `the thumb went ${there.top - top} of 80`);
    await move(500, grip + 100);
    await until('drag outside', async () => at > inside && Math.abs((await thumb()).top - top - 100) <= 1);
    const outside = at;
    assert.ok(outside > inside, `outside the window it goes on: ${inside} to ${outside}`);
    await button(false);
    await move(edge, grip + 20);
    await move(200, grip);
    await widthIs(0);
    assert.equal(at, outside, 'nothing is dragged any more');
  });
  await step('the content under it is not pressed', async () => {
    assert.equal(pressed, 0);
    await move(100, 100); await click();
    await until('content press', () => pressed > 0);
    assert.equal(pressed, 1);
  });
  writeFileSync(join(work, 'stop'), '');
  await Promise.race([exit, sleep(5000, undefined, { ref: false }).then(() => { throw new Error('the program does not end'); })]);
} catch (e) { failed++; console.log(e.stack ?? e); } finally {
  x.close();
  if (child.exitCode === null) child.kill();
  xvfb.kill();
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

// Closing a real X11 window right after typing into it: the app is asked once it has the text, and it is asked in time whatever it
// does. Linux only; needs Xvfb and the Lapis archive.
//
//   node tests/lapis-probe/linux-window/close-e2e.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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
const work = mkdtempSync(join(tmpdir(), 'lith-close-'));
const exe = join(work, 'close');
buildProgram(['--project', join(here, 'close.tsconfig.json'), '-o', exe], { cwd: here });

/** Runs the program in case `which` until it ends; `act` types and closes. The drafts it was asked with, and the ms from the last close to its end. */
async function run(display, which, act, patience = 6000, seed = 1) {
  const child = spawn(exe, [], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: display, LITH_LINUX_DISPLAY: 'x11', LITH_UI_WINDOW: '1', LITH_UI_GPU: '0', XMODIFIERS: '', LITH_E2E_CASE: which, LITH_E2E_SEED: String(seed) } });
  const lines = [];
  let stderr = '', closed = 0;
  child.stderr.on('data', d => { stderr += d; });
  const ready = new Promise(done => createInterface({ input: child.stdout }).on('line', l => { lines.push(l); if (l === 'ready') done(); }));
  const exit = once(child, 'exit').then(() => performance.now());
  let x;
  try {
    x = await X11.open(display);
    await Promise.race([ready, exit.then(() => { throw new Error('the program ended\n' + stderr); })]);
    await sleep(200);
    // No window manager gives the keyboard: the window under the pointer has it.
    await x.inputFocus(1);
    await x.click(100, 30);
    await sleep(200);
    const windows = await x.children(x.root), [window] = windows;
    const asked = () => lines.filter(l => l.startsWith('asked ')).map(l => JSON.parse(l.slice(6)));
    await act({
      x, window, asked,
      async type(text, wait = 0) { for (const c of text) { await x.keys([c]); if (wait) await sleep(wait); } },
      async close(times) { closed = performance.now(); await x.closeWindow(window, times); },
    });
    const end = await Promise.race([exit, sleep(patience).then(() => { throw new Error(`the window does not close (${lines.includes('requested') ? 'it got the request' : 'it got no request'}; ${windows.length} on the screen)\n` + lines.join('\n') + stderr); })]);
    return { asked: asked(), ms: Math.round(end - closed), lines };
  } finally {
    x?.close();
    // Its window must not be there for the next one: that would get the request to close.
    child.kill('SIGKILL');
    await exit;
  }
}

let failed = 0;
async function test(name, body) {
  try {
    console.log(`PASS    ${name}  ${await body() ?? ''}`);
  } catch (e) {
    failed++;
    console.log(`FAIL    ${name}\n${e.stack ?? e}${e.cause ? "\n" + (e.cause.stack ?? e.cause) : ""}`);
  }
}

const { xvfb, display } = await startXvfb();
try {
  const word = 'keptwords,';
  for (const which of ['plain', 'keys', 'slow']) for (const wait of [0, 12]) await test(`typed and closed at once, ten times: ${which}, a key every ${wait} ms`, async () => {
    for (let i = 0; i < 10; i++) {
      const { asked, ms } = await run(display, which, async p => { await p.type(word, wait); await p.close(); });
      assert.deepEqual(asked, [word]);
      assert.ok(ms < (which === 'slow' ? 900 : 500), ms + ' ms');
    }
  });
  await test('keys that wait for a press come first', async () => {
    const { asked } = await run(display, 'keys', async p => {
      await p.x.keys(['C-j']);
      await p.x.click(100, 30);
      await p.type(word);
      await p.close();
    });
    assert.deepEqual(asked, [word]);
  });
  await test('nothing to wait for: closes at once', async () => {
    const all = [];
    for (let i = 0; i < 3; i++) all.push((await run(display, 'plain', p => p.close())).ms);
    assert.ok(Math.max(...all) < 300, all.join(', '));
    return all.join(', ') + ' ms';
  });
  await test('a minimized window and a covered one', async () => {
    const hide = [p => p.x.unmap(p.window), p => p.x.cover()], all = [];
    for (const how of hide) {
      const { asked, ms } = await run(display, 'keys', async p => { await p.type('ab'); await how(p); await sleep(500); await p.close(); });
      assert.deepEqual(asked, ['ab']);
      assert.ok(ms < 500, ms + ' ms');
      all.push(ms);
    }
    return all.join(', ') + ' ms';
  });
  await test('no frame reads the input: closes after a second, with what has come', async () => {
    const { asked, ms } = await run(display, 'keys', async p => { await p.x.keys(['C-h']); await sleep(200); await p.type('ab'); await p.close(); });
    assert.deepEqual(asked, ['ab']);
    assert.ok(ms > 900 && ms < 2000, ms + ' ms');
    return ms + ' ms';
  });
  await test('frames of a second and a half: closes after all of it', async () => {
    const all = [];
    // Wherever in a frame the close comes: before or after the press is read, that the keys wait for.
    for (const later of [0, 400, 800, 1200]) {
      const { asked, ms } = await run(display, 'crawl', async p => {
        await sleep(later);
        await p.x.click(100, 30);
        await p.x.keys(['a', 'Return', 'b', 'Return', 'c']);
        await p.close();
      }, 20000);
      assert.deepEqual(asked, ['a\nb\nc'], later + ' ms later');
      all.push(ms);
    }
    return all.join(', ') + ' ms';
  });
  await test('thirty times with frames of any length: closes after all of it', async () => {
    let longest = 0;
    // A seed as the argument runs that one alone.
    const only = Number(process.argv[2] ?? 0);
    for (let seed = only || 1001; seed <= (only || 1030); seed++) {
      const { asked, ms } = await run(display, 'random', async p => {
        await sleep(seed * 7919 % 700);
        await p.x.click(100, 30);
        await p.x.keys(['a', 'Return', 'b', 'Return', 'c']);
        await p.close();
      }, 20000, seed).catch(e => { throw new Error('seed ' + seed, { cause: e }); });
      assert.deepEqual(asked, ['a\nb\nc'], 'seed ' + seed);
      longest = Math.max(longest, ms);
    }
    return 'at most ' + longest + ' ms';
  });
  await test('no frame reads the input, and it waits for itself: all of it still', async () => {
    const { asked, ms } = await run(display, 'keys', async p => { await p.x.keys(['C-h']); await sleep(200); await p.x.keys(['a', 'Return', 'b', 'Return', 'c']); await p.close(); });
    assert.deepEqual(asked, ['a\nb\nc']);
    assert.ok(ms > 900 && ms < 2500, ms + ' ms');
    return ms + ' ms';
  });
  await test('typing on after the close button does not put it off', async () => {
    for (const hang of [true, false]) {
      const { asked, ms } = await run(display, 'keys', async p => {
        if (hang) { await p.x.keys(['C-h']); await sleep(200); }
        await p.type('ab');
        await p.close();
        // Each Enter holds the keys after it until the app has answered.
        for (const end = performance.now() + 5000; performance.now() < end && !p.asked().length; await sleep(20)) await p.x.keys(['Return', 'c']);
      });
      assert.equal(asked.length, 1);
      assert.ok(asked[0].startsWith('ab'), asked[0]);
      assert.ok(ms < (hang ? 2500 : 500), ms + ' ms');
    }
  });
  await test('a handler that fails does not keep the window', async () => {
    const { asked, ms, lines } = await run(display, 'keys', async p => { await p.type('a'); await p.x.keys(['C-t']); await p.type('b'); await p.close(); });
    assert.deepEqual(asked, ['ab'], lines.join('\n'));
    assert.ok(ms < 1500, ms + ' ms');
    return ms + ' ms';
  });
  await test('refused: asked once for two clicks, and what is typed after it counts', async () => {
    const { asked } = await run(display, 'refuse', async p => {
      await p.type('a');
      await p.x.keys(['C-j']);
      await p.close(2);
      await sleep(1800);
      assert.deepEqual(p.asked(), ['a']);
      await p.type('bc');
      await p.close();
    });
    assert.deepEqual(asked, ['a', 'abc']);
  });
} finally {
  xvfb.kill();
  rmSync(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

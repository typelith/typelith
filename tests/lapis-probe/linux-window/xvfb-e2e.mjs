// end to end: a Lapis program built with `lith build` opens a real window, on X11 under Xvfb and on Wayland under a
// headless sway. The window's pixels (GetImage; grim) must equal the offscreen golden frames of the same scene, and a real pointer
// click (XTEST; a virtual pointer) must reach the program and change the frame. Linux only; needs Xvfb, sway and grim (never installed
// by this script; a missing one is reported NOT RUN) and the Lapis archive.
//
//   node tests/lapis-probe/linux-window/xvfb-e2e.mjs [--mode cpu|vulkan|both] [--display x11|wayland|both] [--keep]
//
// cpu: LITH_UI_GPU=0, the window presents CPU frames through the kernel's bitmap path (wl_shm / PutImage); the
//      screenshot must equal the offscreen golden byte for byte.
// vulkan: LITH_UI_GPU=1 (fails instead of falling back), the window presents through lapis-gpu's Vulkan
//      swapchain (VK_KHR_xcb_surface / VK_KHR_wayland_surface); the golden is the Vulkan offscreen frame (byte for byte, the swapchain image is a
//      blit of it) and it is also compared with the CPU golden within lapis-gpu's tolerance (max 2, >1 on ≤ 1%).
//      Needs a Vulkan ICD (e.g. lavapipe via VK_ICD_FILENAMES); without one this mode is reported NOT RUN.
// both (default): cpu, then no renderer asked for (whatever is used must show the frame), then vulkan.
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { isolatedEnv } from '../../../tools/platform-env/linux-session.mjs';
import { startSway } from '../../linux-env/sway.mjs';
import { lapisArchive } from '../archive.mjs';
import { VirtualPointer, windowAtSize } from './wayland.mjs';
import { startXvfb } from './xvfb.mjs';
import { X11 } from './x11.mjs';
import { buildProgram } from "../../../packages/compiler/test/support/build-program.mjs";
import { decodePng } from '../../../packages/compiler/src/driver/inspector/png.ts';

const { values: opts } = parseArgs({ options: { mode: { type: 'string', default: 'both' }, display: { type: 'string', default: 'both' }, keep: { type: 'boolean' } } });
const here = import.meta.dirname;
const lith = resolve(here, '../../..');
const work = mkdtempSync(join(tmpdir(), 'lith-xvfb-'));
const results = [];
const record = (check, status, note = '') => { results.push({ check, status, note }); console.log(`${status.padEnd(7)} ${check}${note ? '  ' + note : ''}`); };

/** PNG (8-bit RGBA, as png::encode writes) → tightly packed RGB. */
function readPng(path) {
  const png = readFileSync(path);
  if (png[24] !== 8 || png[25] !== 6) throw new Error(`${path}: not 8-bit RGBA`);
  const { w: width, h: height, data } = decodePng(png);
  const rgb = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) rgb.set(data.subarray(4 * i, 4 * i + 3), 3 * i);
  return { width, height, rgb };
}

function compare(shot, golden) {
  if (shot.width !== golden.width || shot.height !== golden.height) return { max: 255, over1: 1, differ: 1, size: `${shot.width}x${shot.height} vs ${golden.width}x${golden.height}` };
  let max = 0, over1 = 0, differ = 0;
  const n = shot.width * shot.height;
  for (let i = 0; i < n; i++) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(shot.rgb[3 * i + c] - golden.rgb[3 * i + c]));
    if (d) differ++;
    if (d > 1) over1++;
    max = Math.max(max, d);
  }
  return { max, over1: over1 / n, differ: differ / n };
}
const fmt = d => d.size ?? `max ${d.max}, differ ${(d.differ * 100).toFixed(3)}%, >1 ${(d.over1 * 100).toFixed(3)}%`;

function build() {
  const exe = join(work, 'app');
  buildProgram(['--project', join(here, 'tsconfig.json'), '-o', exe], { cwd: here });
  return exe;
}

/** Runs the probe offscreen: golden a.png / b.png, 400x160 unless env says another LITH_E2E_SIZE. */
function golden(exe, name, env) {
  const dir = join(work, name);
  mkdirSync(dir);
  const r = spawnSync(exe, [], { encoding: 'utf8', timeout: 60000, env: { ...strip(), LITH_UI_WINDOW: '0', ...env, LITH_E2E_OUT: dir } });
  if (r.status !== 0) throw new Error(`offscreen ${name} run failed (${r.status})\n${r.stderr}`);
  const sizes = {};
  return { a: readPng(join(dir, 'a.png')), b: readPng(join(dir, 'b.png')), stderr: r.stderr,
    /** The frames at the size `WxH`. */
    at: size => sizes[size] ??= golden(exe, `${name}-${size}`, { ...env, LITH_E2E_SIZE: size }) };
}

function strip() {
  const e = isolatedEnv();
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'LITH_UI_WINDOW', 'LITH_UI_GPU', 'LITH_LINUX_DISPLAY']) delete e[k];
  return e;
}

/** The probe's top-level window (the only viewable child of the root). */
async function probeWindow(x) {
  for (let i = 0; i < 100; i++) {
    for (const w of (await x.children(x.root)).reverse()) {
      if (await x.mapped(w)) return { id: w, ...(await x.geometry(w)) };
    }
    await sleep(50);
  }
  throw new Error('no viewable window');
}

/** The X11 session: { env, window(), image(window), click(window, x, y), close() }, as waylandScreen. */
async function x11Screen() {
  const { xvfb, display } = await startXvfb();
  const x = await X11.open(display);
  return {
    env: { DISPLAY: display, LITH_LINUX_DISPLAY: 'x11' },
    window: () => probeWindow(x),
    image: w => x.image(w.id, 0, 0, w.width, w.height),
    click: (w, dx, dy) => x.click(w.x + dx, w.y + dy),
    close() { x.close(); xvfb.kill(); },
  };
}

async function waylandScreen() {
  const runtime = mkdtempSync('/tmp/lith-wl-'); // a short path: it holds sockets
  const base = { ...strip(), XDG_RUNTIME_DIR: runtime };
  const sway = await startSway('sway', base, 'output * resolution 640x480\nfor_window [title=".*"] floating enable, border none, move absolute position 0 0\n');
  const env = { ...base, ...sway.env };
  const close = () => { sway.child.kill(); rmSync(runtime, { recursive: true, force: true }); };
  try {
    const pointer = await VirtualPointer.open(env, 640, 480);
    const tree = () => JSON.parse(spawnSync('swaymsg', ['-r', '-t', 'get_tree'], { env, encoding: 'utf8' }).stdout);
    const find = node => node.app_id !== undefined && node.pid ? node : [...node.nodes, ...node.floating_nodes].map(find).find(Boolean);
    return {
      env: { XDG_RUNTIME_DIR: runtime, ...sway.env, LITH_LINUX_DISPLAY: 'wayland' },
      async window() {
        for (let i = 0; i < 100; i++) {
          const node = find(tree());
          if (node?.visible) return node.rect;
          await sleep(50);
        }
        throw new Error('sway shows no window');
      },
      image(w) {
        const r = spawnSync('grim', ['-t', 'ppm', '-g', `${w.x},${w.y} ${w.width}x${w.height}`, '-'], { env, maxBuffer: 1 << 24 });
        const head = /^P6\s(\d+)\s(\d+)\s255\s/.exec(r.stdout.toString('latin1', 0, 40));
        if (r.status !== 0 || head === null) throw new Error('grim failed: ' + r.stderr);
        return { width: Number(head[1]), height: Number(head[2]), rgb: r.stdout.subarray(head[0].length) };
      },
      click: (w, dx, dy) => pointer.click(w.x + dx, w.y + dy),
      // sway resizes around the middle: put the corner back, or the picture is taken beside the window.
      resize(width, height) {
        const r = spawnSync('swaymsg', ['-r', `resize set ${width} ${height}, move absolute position 0 0`], { env, encoding: 'utf8' });
        const replies = r.status === 0 && JSON.parse(r.stdout);
        if (!Array.isArray(replies) || !replies.length || !replies.every(reply => reply.success === true)) {
          throw new Error(`sway resize to ${width}x${height} failed: ${r.error ?? r.stderr + r.stdout}`);
        }
      },
      close() { pointer.close(); close(); },
    };
  } catch (e) { close(); throw e; }
}

/** Waits like settle(), for the size that the compositor gives the window: `at` returns the golden frame of a size. */
async function settleAtItsSize(screen, at, original) {
  let size, end = Date.now() + 5000;
  for (;;) {
    const win = await screen.window(), now = `${win.width}x${win.height}`;
    if (original && win.width === original.width && win.height === original.height) {
      if (Date.now() > end) throw new Error(`window still at its original size ${now} after resize`);
      await sleep(50);
      continue;
    }
    const golden = at(now);
    if (size !== now) { size = now; end = Date.now() + 5000; }
    const diff = compare(await screen.image(win), golden);
    if (diff.max === 0 || Date.now() > end) return { win, detail: `${now}: ${fmt(diff)}`, same: diff.max === 0 };
    await sleep(50);
  }
}

/** The window's picture, once it equals `golden`, or how it differs after 5 s. */
async function settle(screen, win, golden) {
  const end = Date.now() + 5000;
  for (;;) {
    const image = await screen.image(win), diff = compare(image, golden);
    if (diff.max === 0 || Date.now() > end) return { image, diff };
    await sleep(50);
  }
}

async function windowed(exe, screen, protocol, renderer, gold) {
  const mode = `${protocol} ${renderer}`;
  const dir = join(work, `win-${protocol}-${renderer}`);
  mkdirSync(dir);
  const env = { ...strip(), ...screen.env, LITH_UI_BACKEND_LOG: '1', LITH_E2E_OUT: dir,
    LITH_UI_GPU: renderer === 'cpu' ? '0' : '1' };
  const child = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  const lines = createInterface({ input: child.stdout });
  const seen = [];
  const waiters = [];
  lines.on('line', l => { seen.push(l); for (const w of waiters.splice(0)) w(); });
  const until = async (pred, ms) => {
    const t = Date.now();
    while (!seen.some(pred)) {
      if (Date.now() - t > ms || child.exitCode !== null) throw new Error(`timed out waiting for output; stdout ${JSON.stringify(seen)}\n${stderr}`);
      await new Promise(r => { waiters.push(r); setTimeout(r, 100); });
    }
  };
  try {
    await until(l => l === 'ready', 30000);
    const backend = /renderer platform \(([^ ]+)/.exec(stderr)?.[1] ?? '?';
    const want = renderer === 'cpu' ? 'CPU' : 'Vulkan';
    record(`${mode}: window backend`, backend === want ? 'PASS' : 'FAIL', `"${backend}" (want ${want})`);
    const win = await screen.window();
    const { image: a, diff: da } = await settle(screen, win, gold.a);
    record(`${mode}: window = offscreen golden a`, da.max === 0 ? 'PASS' : 'FAIL', fmt(da));
    if (gold.cpu) {
      const dc = compare(a, gold.cpu.a);
      record(`${mode}: window vs CPU golden a (tolerance)`, dc.max <= 2 && dc.over1 <= 0.01 ? 'PASS' : 'FAIL', fmt(dc));
    }
    // The button: p-6 (24 px) from the top-left, 128 × 96.
    await screen.click(win, 24 + 64, 24 + 48);
    await until(l => l === 'settled' || l === 'no click', 30000);
    const clicked = seen.find(l => l.startsWith('clicked'));
    record(`${mode}: a pointer click reaches onClick`, clicked === 'clicked 88 72' ? 'PASS' : 'FAIL', clicked ?? 'no click event');
    const { image: b, diff: db } = await settle(screen, win, gold.b);
    record(`${mode}: window after click = offscreen golden b`, db.max === 0 ? 'PASS' : 'FAIL', fmt(db));
    if (screen.resize !== undefined) {
      // Faster than the frames: a Vulkan swapchain may skip some of them, though not in every run (the unit test for that is
      // a_skipped_frame_does_not_hide_the_window). sway takes the size of a frame for the size of a floating window, so a frame
      // that arrives after a resize undoes it, and the last size asked for need not be the last configure.
      for (let i = 0; i <= 40; i++) screen.resize(300 + 37 * i % 200, 120 + 23 * i % 150);
      const resized = await settleAtItsSize(screen, size => gold.at(size).b, win);
      record(`${mode}: after 41 resizes the new frame matches its golden`, resized.same ? 'PASS' : 'FAIL', resized.detail);
      // One isolated size outside the burst and different from the initial frame.
      const target = gold.at('512x208');
      screen.resize(target.b.width, target.b.height);
      const before = await settle(screen, await windowAtSize(screen, target.b), target.b);
      record(`${mode}: the window draws at the final requested size`, before.diff.max === 0 ? 'PASS' : 'FAIL', fmt(before.diff));
      await screen.click(await windowAtSize(screen, target.b), 24 + 64, 24 + 48);
      const after = await settle(screen, await windowAtSize(screen, target.a), target.a);
      await windowAtSize(screen, target.a);
      record(`${mode}: the window still draws after resizing and clicking`, after.diff.max === 0 ? 'PASS' : 'FAIL', fmt(after.diff));
    }
    if (opts.keep) writeFileSync(join(dir, 'shots.json'), JSON.stringify({ a: a.rgb.toString('base64'), b: b.rgb.toString('base64') }));
    writeFileSync(join(dir, 'stop'), '');
    const [code] = child.exitCode !== null ? [child.exitCode] : await once(child, 'exit');
    record(`${mode}: program exit`, code === 0 ? 'PASS' : 'FAIL', `exit ${code}${code ? '\n' + stderr : ''}`);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

/** The displays that the GPU cannot present to. */
const cpuOnly = new Set();
/** With nothing asked for, the window shows its frame whatever the display can present: an X server without DRI3 gives many GPUs a
 *  surface they cannot present to, and then the CPU draws, said once. */
async function unforced(exe, screen, protocol, gold) {
  const mode = `${protocol} default`;
  const dir = join(work, `win-${protocol}-default`);
  mkdirSync(dir);
  const child = spawn(exe, [], { env: { ...strip(), ...screen.env, LITH_UI_BACKEND_LOG: '1', LITH_E2E_OUT: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '', stdout = '';
  child.stderr.on('data', d => { stderr += d; });
  child.stdout.on('data', d => { stdout += d; });
  try {
    for (const end = Date.now() + 30000; !stdout.includes('ready\n'); await sleep(50)) {
      if (Date.now() > end || child.exitCode !== null) throw new Error(`no window\n${stderr}`);
    }
    const shot = (await settle(screen, await screen.window(), gold.a)).image, d = compare(shot, gold.a);
    const backend = /renderer platform \(([^ ]+)/.exec(stderr)?.[1] ?? '?';
    record(`${mode}: the window shows its frame`, d.max <= 2 && d.over1 <= 0.01 ? 'PASS' : 'FAIL', `${backend}: ${fmt(d)}`);
    const said = stderr.split('\n').filter(l => /Vulkan.*(unavailable|failed)/i.test(l));
    record(`${mode}: leaving the GPU is said once`, said.length === (backend === 'CPU' ? 1 : 0) ? 'PASS' : 'FAIL', said.slice(0, 3).join(' | '));
    if (backend === 'CPU') cpuOnly.add(protocol);
    writeFileSync(join(dir, 'stop'), '');
    if (child.exitCode === null) await once(child, 'exit');
  } finally {
    if (child.exitCode === null) child.kill();
  }
}


const installed = tool => spawnSync('which', [tool], { stdio: 'ignore' }).status === 0;
const screens = [];
try {
  if (process.platform !== 'linux') throw new Error('Linux only');
  if (!existsSync(lapisArchive)) {
    record('window e2e', 'NOT RUN', `no Lapis archive at ${lapisArchive} (node tools/lith-native.mjs lapis-archive)`);
    process.exit(2);
  }
  const exe = build();
  record('lith build (Linux, Lapis archive)', 'PASS');
  for (const [protocol, start, ...tools] of [['x11', x11Screen, 'Xvfb'], ['wayland', waylandScreen, 'sway', 'swaymsg', 'grim']]) {
    if (opts.display !== 'both' && opts.display !== protocol) continue;
    const absent = tools.filter(t => !installed(t));
    if (absent.length > 0) record(protocol, 'NOT RUN', 'not installed: ' + absent.join(', '));
    else screens.push([protocol, await start()]);
  }
  const cpu = golden(exe, 'golden-cpu', { LITH_UI_GPU: '0' });
  const ab = compare(cpu.a, cpu.b);
  record('offscreen golden a differs from b (the click is visible)', ab.differ > 0.01 ? 'PASS' : 'FAIL', fmt(ab));
  if (opts.mode === 'cpu' || opts.mode === 'both') for (const [protocol, screen] of screens) await windowed(exe, screen, protocol, 'cpu', cpu);
  if (opts.mode === 'both') for (const [protocol, screen] of screens) await unforced(exe, screen, protocol, cpu);
  if (opts.mode === 'vulkan' || opts.mode === 'both') {
    let vk;
    try {
      vk = golden(exe, 'golden-vulkan', { LITH_UI_GPU: '1' });
    } catch (e) {
      if (!/LITH_UI_GPU=1 but Vulkan is unavailable \((?!liblith\.a was built without)/.test(e.message)) throw e;
      record('vulkan', 'NOT RUN', 'no usable Vulkan driver offscreen: ' + String(e.message).split('\n').slice(0, 3).join(' | '));
    }
    if (vk) {
      const d = compare(vk.a, cpu.a);
      record('vulkan offscreen golden vs CPU golden (tolerance)', d.max <= 2 && d.over1 <= 0.01 ? 'PASS' : 'FAIL', fmt(d));
      for (const [protocol, screen] of screens) {
        if (cpuOnly.has(protocol)) record(`${protocol} vulkan`, 'NOT RUN', 'this display cannot be presented to');
        else await windowed(exe, screen, protocol, 'vulkan', { ...vk, cpu });
      }
    }
  }
} catch (e) {
  record('window e2e', 'FAIL', String(e.stack ?? e));
} finally {
  for (const [, screen] of screens) screen.close();
  if (!opts.keep) rmSync(work, { recursive: true, force: true });
  else console.log('kept ' + work);
}
const failed = results.filter(r => r.status === 'FAIL').length;
console.log(`\n${results.filter(r => r.status === 'PASS').length} pass, ${failed} fail, ${results.filter(r => r.status === 'NOT RUN').length} not run`);
process.exit(failed ? 1 : 0);

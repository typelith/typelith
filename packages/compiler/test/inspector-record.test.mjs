// INSP-2 units: PNG codec, contact sheet layout and pixels, anomaly taggers, the host-side ring buffer, settle detection,
// dirty-frame dedupe, offline dump after a crash and replay. No target: a fake probe, an in-memory disk and a virtual clock.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { compactPng, decodePng, encodePng } from "../src/driver/inspector/png.ts";
import { BAR, SEP, SHEET_MAX, chooseLayout, cellOrigin, paginate, renderSheet, titleText } from "../src/driver/inspector/sheet.ts";
import { hoverThrash, tagStep } from "../src/driver/inspector/anomaly.ts";
import { pollFrameStatus, Recorder, RING_STEPS, SETTLE_CAP_MS } from "../src/driver/inspector/recorder.ts";
import { dumpFromDisk, parseDuration } from "../src/driver/inspector/record-offline.ts";
import { replay } from "../src/driver/commands/replay.ts";
import { inspectOrOffline } from "../src/driver/commands/record-cli.ts";
import { recordFs } from "../src/driver/inspector/record-fs.ts";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { InspectorGateway } from "../src/driver/inspector/gateway.ts";
import { writeSheets } from "../src/driver/inspector/record-trace.ts";

function raster(w, h, rgb) {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set([rgb[0], rgb[1], rgb[2], 255], i * 4);
  return { w, h, data };
}

function memoryFs() {
  const files = new Map();
  const under = (p, prefix) => p === prefix || p.startsWith(prefix + "/");
  return {
    files,
    mkdirp() {},
    write: (p, d) => files.set(p, typeof d === "string" ? new TextEncoder().encode(d) : d),
    append: (p, text) => { files.set(p, new TextEncoder().encode((files.has(p) ? new TextDecoder().decode(files.get(p)) : "") + text)); },
    read: p => { const d = files.get(p); if (!d) throw Error("ENOENT " + p); return d; },
    exists: p => [...files.keys()].some(k => under(k, p)),
    remove: p => { for (const k of [...files.keys()]) if (under(k, p)) files.delete(k); },
    rename: (a, b) => { for (const k of [...files.keys()]) if (under(k, a)) { files.set(b + k.slice(a.length), files.get(k)); files.delete(k); } },
    join: (...parts) => parts.join("/").replace(/\/+/g, "/"),
  };
}

function fakeClock() {
  let t = 0;
  const timers = [];
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
  return {
    now: () => t,
    pending: () => timers.length,
    sleep: ms => new Promise(resolve => timers.push({ at: t + ms, resolve })),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        await flush();
        const next = timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) { t = end; await flush(); return; }
        timers.splice(timers.indexOf(next), 1);
        t = Math.max(t, next.at);
        next.resolve();
      }
    },
  };
}

/** A scripted target: `state()` gives what T0 would report and what the window shows. */
function fakeProbe(clock, script) {
  return {
    status: async () => ({ frame: Math.floor(clock.now() / 16), slowUs: 0, ...script.status(clock.now()) }),
    shot: async () => ({ png: (script.stored ? storedPng : encodePng)(raster(script.w ?? 200, script.h ?? 160, script.color(clock.now()))) }),
    layout: async () => ({ overflow: script.overflow?.(clock.now()) ?? [], shifted: !!script.shifted }),
    tree: async () => script.tree?.() ?? "view\n  button Go",
  };
}

function make(script, wall = 1000) {
  const clock = fakeClock();
  const fs = memoryFs();
  const recorder = new Recorder(fs, clock, "/p/.lith/records", () => wall);
  recorder.probe = () => {
    const probe = fakeProbe(clock, script);
    return { ...probe, status: () => pollFrameStatus(probe.status, recorder) };
  };
  return { clock, fs, recorder };
}

const input = (action, extra = {}) => ({ action, params: { action }, events: [{ kind: 16 }], logged: () => 1, exceptions: () => 0, ...extra });
const quiet = { status: () => ({ seq: 1, motion: false }), color: () => [10, 20, 30] };

/** As the target encodes it, in stored zlib blocks: IDAT re-deflated at level 0 (fresh CRC). */
function storedPng(image, change = raw => raw) {
  const png = encodePng(image);
  const idat = 33, n = new DataView(png.buffer).getUint32(idat);
  const raw = new Uint8Array(deflateSync(change(inflateSync(png.subarray(idat + 8, idat + 8 + n))), { level: 0 }));
  const stored = new Uint8Array(png.length - n + raw.length);
  stored.set(png.subarray(0, idat));
  const sv = new DataView(stored.buffer);
  sv.setUint32(idat, raw.length);
  stored.set(png.subarray(idat + 4, idat + 8), idat + 4);
  stored.set(raw, idat + 8);
  sv.setUint32(idat + 8 + raw.length, crc32(stored.subarray(idat + 4, idat + 8 + raw.length)));
  stored.set(png.subarray(idat + 12 + n), idat + 12 + raw.length);
  return stored;
}

test("png: encode / decode round-trip; the target's stored-block frames compact without losing a pixel", () => {
  const flat = raster(64, 64, [9, 9, 9]);
  const stored = storedPng(flat);
  assert.deepEqual(decodePng(stored), flat, "stored blocks decode");
  assert.ok(compactPng(stored).length < stored.length);
  assert.deepEqual(decodePng(compactPng(stored)), flat, "compacting keeps every pixel");
  assert.deepEqual(decodePng(compactPng(encodePng(flat))), flat, "an already compact frame");
  const r = raster(17, 9, [1, 2, 3]);
  r.data[40] = 200;
  assert.deepEqual(decodePng(encodePng(r)), r);
});

test("png: decodePng rejects truncated chunks, bad CRCs and headers that would allocate gigabytes", () => {
  const png = encodePng(raster(4, 3, [5, 6, 7]));
  const crc = png.slice();
  crc[33 + 8] ^= 1; // first IDAT body byte (signature 8 + IHDR 25)
  assert.throws(() => decodePng(crc), /PNG: bad CRC in IDAT/);
  assert.throws(() => decodePng(png.subarray(0, png.length - 20)), /PNG: truncated IDAT chunk/);
  const huge = png.slice();
  const view = new DataView(huge.buffer);
  view.setUint32(16, 0x10000);
  view.setUint32(20, 0x10000);
  view.setUint32(29, crc32(huge.subarray(12, 29)));
  assert.throws(() => decodePng(huge), /PNG: 65536x65536 image too large/);
  assert.throws(() => decodePng(storedPng(raster(4, 3, [5, 6, 7]), raw => (raw[0] = 5, raw))), /PNG: bad filter/);
  assert.throws(() => decodePng(storedPng(raster(4, 3, [5, 6, 7]), raw => raw.subarray(1))), /PNG: image data of the wrong size/);
  assert.throws(() => decodePng(png.subarray(0, 33)), /PNG: no IEND/);
});

test("sheet layout: 2x3 landscape, 4x2 portrait, long edge never above 2048 and cells never shrink with the page count", () => {
  for (const [w, h, cols, rows] of [[1280, 800, 2, 3], [1920, 1080, 2, 3], [390, 844, 4, 2], [1170, 2532, 4, 2], [200, 160, 2, 3]]) {
    const l = chooseLayout(w, h);
    assert.deepEqual([l.cols, l.rows, l.per], [cols, rows, cols * rows]);
    assert.ok(l.width <= SHEET_MAX && l.height <= SHEET_MAX, JSON.stringify(l));
    assert.ok(Math.max(l.width, l.height) > SHEET_MAX - 90 || (w <= l.cellW && h <= l.cellH), "uses the room unless frames fit 1:1");
    assert.ok(l.cellW <= w && l.cellH <= h, "never upscaled");
  }
  const small = chooseLayout(200, 160);
  assert.deepEqual([small.cellW, small.cellH], [200, 160], "a small window stays 1:1");
  assert.deepEqual(paginate([...Array(13).keys()], 6).map(p => p.length), [6, 6, 1]);
  const l = chooseLayout(1280, 800);
  assert.deepEqual(chooseLayout(1280, 800), l, "the grid depends on the window only");
});

test("sheet pixels: black 24px bar with white text, 2px separators, frame content below the bar", () => {
  const fs = memoryFs(), png = encodePng(raster(8, 4, [1, 2, 3]));
  const frames = Array.from({ length: 7 }, (_, n) => ({ n, file: String(n), t: n, action: "sample", tags: [] }));
  fs.read = p => {
    if (p === "/r/6") assert.ok(fs.exists("/r/sheet_01.png"), "first sheet written before loading page two");
    return png;
  };
  assert.equal(writeSheets(fs, "/r", { frames }).length, 2);
  const l = chooseLayout(200, 160);
  const sheet = renderSheet(l, [
    { frame: raster(200, 160, [200, 30, 30]), title: titleText(1, 0, "click -> @e3", false) },
    { frame: raster(200, 160, [30, 200, 30]), title: titleText(2, 250, "hover -> @e1", true) },
  ]);
  const px = (x, y) => [...sheet.data.subarray((y * sheet.w + x) * 4, (y * sheet.w + x) * 4 + 3)];
  const a = cellOrigin(l, 0), b = cellOrigin(l, 1);
  assert.deepEqual([a.x, a.y], [SEP, SEP]);
  assert.deepEqual(px(0, 0), [128, 128, 128], "separator");
  assert.deepEqual(px(1, 50), [128, 128, 128], "2 px wide");
  assert.deepEqual(px(a.x + 3, a.y + 1), [0, 0, 0], "bar background");
  assert.deepEqual(px(a.x + 100, a.y + BAR + 80), [200, 30, 30], "frame 1");
  assert.deepEqual(px(b.x + 100, b.y + BAR + 80), [30, 200, 30], "frame 2");
  let white = 0, black = 0;
  for (let y = a.y; y < a.y + BAR; y++) for (let x = a.x; x < a.x + l.cellW; x++) {
    const [r, g, bl] = px(x, y);
    if (r === 255 && g === 255 && bl === 255) white++; else if (r === 0 && g === 0 && bl === 0) black++;
  }
  assert.ok(white > 100, "text pixels " + white);
  assert.ok(black > white, "bar is mostly black");
  assert.deepEqual(px(a.x + 5, a.y + BAR + 5), [200, 30, 30]);
  assert.equal(titleText(7, 83, "idle", true), "#007  +0083ms  idle  [⚠️ ANOMALY]");
});

test("sheet downscales a window larger than the grid, keeping every pixel inside 2048", () => {
  const l = chooseLayout(1280, 800);
  const sheet = renderSheet(l, [{ frame: raster(1280, 800, [9, 99, 199]), title: titleText(1, 0, "click", false) }]);
  assert.ok(sheet.w <= SHEET_MAX && sheet.h <= SHEET_MAX);
  const a = cellOrigin(l, 0);
  assert.deepEqual([...sheet.data.subarray(((a.y + BAR + 10) * sheet.w + a.x + 10) * 4, ((a.y + BAR + 10) * sheet.w + a.x + 10) * 4 + 3)], [9, 99, 199]);
});

test("anomaly taggers", () => {
  const base = { action: "click", occluded: false, unchanged: false, logged: 0, exceptions: 0, slowUs: 0, newOverflow: 0 };
  assert.deepEqual(tagStep({ ...base, occluded: true }), ["DEAD_CLICK", "OCCLUDED"]);
  assert.deepEqual(tagStep({ ...base, unchanged: true }), ["DEAD_CLICK"]);
  assert.deepEqual(tagStep({ ...base, unchanged: true, logged: 1 }), [], "a click that logged did something");
  assert.deepEqual(tagStep({ ...base, action: "hover", unchanged: true }), []);
  assert.deepEqual(tagStep({ ...base, newOverflow: 2, slowUs: 40_000, exceptions: 1 }), ["LAYOUT_OVERFLOW", "JANK", "ERROR"]);
  const ime = (before, after) => ({ ...base, action: "press", ime: { before, after } });
  assert.deepEqual(tagStep(ime({ session: 4, composing: true }, { session: 0, composing: false })), ["IME_DROPPED"]);
  assert.deepEqual(tagStep(ime({ session: 4, composing: true }, { session: 4, composing: false })), [], "committed in place");
  assert.deepEqual(tagStep(ime({ session: 4, composing: false }, { session: 0, composing: false })), [], "not composing");
  // A/B/A/B inside 200 ms is 6 enter/leave events; slow hovering is not a thrash.
  const fast = [10, 60, 110, 160].map((t, i) => ({ t, hit: i % 2 ? "#2" : "#1" }));
  assert.deepEqual(hoverThrash(fast), [2, 3]);
  assert.deepEqual(hoverThrash(fast.map(s => ({ ...s, t: s.t * 10 }))), []);
  assert.deepEqual(hoverThrash([{ t: 0, hit: "#1" }, { t: 50, hit: "#2" }]), [], "one move is 2 events");
});

test("ring buffer keeps 200 steps and drops the files of the ones it forgets", async () => {
  const { clock, fs, recorder } = make(quiet);
  for (let i = 0; i < RING_STEPS + 20; i++) {
    await recorder.before();
    recorder.step(input("click", { ref: "@e1" }));
    await clock.advance(100);
  }
  await recorder.drain();
  const frames = [...fs.files.keys()].filter(k => k.startsWith("/p/.lith/records/ring/frames/"));
  assert.equal(frames.length, RING_STEPS);
  const tape = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/tape.jsonl")).trim().split("\n");
  assert.equal(tape.length, RING_STEPS);
  assert.equal(JSON.parse(tape[0]).n, 21);
});

test("ring buffer keeps 30 seconds", async () => {
  const { clock, fs, recorder } = make(quiet);
  for (let i = 0; i < 8; i++) {
    await recorder.before();
    recorder.step(input("click"));
    await clock.advance(5000);
  }
  await recorder.drain();
  const ts = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/tape.jsonl")).trim().split("\n").map(l => JSON.parse(l).t);
  assert.ok(ts.length >= 5 && ts.length <= 7, ts.join());
  assert.ok(ts[ts.length - 1] - ts[0] <= 30_000);
});

test("settled mode waits for finite motion, ignores infinite loops and gives up after 1500 ms", async () => {
  // A 300 ms transition starts at the click; the frame must come after it.
  let t0 = 0;
  const finite = { status: now => ({ seq: 1, motion: now - t0 < 300 }), color: now => now - t0 < 300 ? [255, 0, 0] : [0, 0, 255] };
  let a = make(finite);
  t0 = 0;
  await a.recorder.before();
  a.recorder.step(input("click"));
  await a.clock.advance(1000);
  let frames = [...a.fs.files.keys()].filter(k => k.includes("/ring/frames/"));
  assert.equal(frames.length, 1);
  const png = decodePng(a.fs.files.get(frames[0]));
  assert.deepEqual([...png.data.subarray(0, 3)], [0, 0, 255], "the settled frame, not the first one");
  // An infinite loop never reports motion (the target excludes it), so settle returns after the quiet window only.
  const loop = { status: () => ({ seq: 1, motion: false }), color: now => [Math.floor(now / 10) % 255, 0, 0] };
  a = make(loop);
  await a.recorder.before();
  const begin = a.clock.now();
  a.recorder.step(input("click"));
  await a.clock.advance(200);
  assert.equal([...a.fs.files.keys()].filter(k => k.includes("/ring/frames/")).length, 1);
  assert.ok(a.clock.now() - begin <= 200);
  // Motion that never ends is capped.
  a = make({ status: () => ({ seq: 1, motion: true }), color: () => [1, 2, 3] });
  await a.recorder.before();
  a.recorder.step(input("click"));
  await a.clock.advance(SETTLE_CAP_MS - 100);
  assert.equal([...a.fs.files.keys()].filter(k => k.includes("/ring/frames/")).length, 0, "still waiting");
  await a.clock.advance(300);
  assert.equal([...a.fs.files.keys()].filter(k => k.includes("/ring/frames/")).length, 1, "cap reached");
});

test("the ring and a settled recording share one compressed frame", async () => {
  const a = make({ ...quiet, stored: true });
  const info = a.recorder.start(undefined);
  await a.recorder.before();
  a.recorder.step(input("click"));
  await a.clock.advance(1000);
  const file = dir => a.fs.files.get([...a.fs.files.keys()].find(k => k.startsWith(dir + "/frames/")));
  assert.ok(file(info.dir));
  assert.equal(file(info.dir), file("/p/.lith/records/ring"), "compressed twice");
});

test("motion mode: 12 fps grid, frames only when the pixels changed, idle time is a timeline row", async () => {
  // Pixels animate between 500 ms and 750 ms (a 300 ms transition), and are still otherwise.
  const script = { status: () => ({ seq: 1, motion: false }), color: now => now < 500 ? [0, 0, 0] : now >= 800 ? [250, 250, 250] : [Math.round((now - 500) / 300 * 250), 0, 0] };
  const { clock, fs, recorder } = make(script);
  const info = recorder.start(12);
  assert.equal(info.mode, "motion");
  await clock.advance(3000);
  const summary = await recorder.stop();
  const names = [...fs.files.keys()].filter(k => k.startsWith(info.dir + "/frames/"));
  // First frame at the first tick, 3 intermediate states of the transition (83.3 ms grid inside 500..800), then the end state.
  assert.ok(names.length >= 5 && names.length <= 7, names.join("\n"));
  const colours = names.map(n => decodePng(fs.files.get(n)).data[0]);
  assert.equal(new Set(colours).size, colours.length, "no duplicate frame: " + colours);
  const intermediate = colours.filter(c => c > 0 && c < 250).length;
  assert.ok(intermediate >= 3, "intermediate states " + intermediate);
  assert.ok(summary.idleMs >= 2000, "idle recorded: " + summary.idleMs);
  const trace = new TextDecoder().decode(fs.files.get(info.dir + "/trace.jsonl"));
  assert.match(trace, /"label":"idle \+\d+ms"/);
  assert.ok(summary.sheets.includes("sheet_01.png"));
  const sheet = decodePng(fs.files.get(info.dir + "/sheet_01.png"));
  assert.ok(sheet.w <= SHEET_MAX && sheet.h <= SHEET_MAX);
  const still = await (async () => {
    const r = make({ status: () => ({ seq: 1, motion: false }), color: () => [5, 5, 5] });
    const i = r.recorder.start(12);
    await r.clock.advance(2000);
    await r.recorder.stop();
    return [...r.fs.files.keys()].filter(k => k.startsWith(i.dir + "/frames/")).length;
  })();
  assert.equal(still, 1, "2 s of stillness is one frame (the first), zero repeats");
});

test("motion mode keeps sampling while an interaction's animation runs (a step does not wait for it)", async () => {
  const script = { status: now => ({ seq: 1, motion: now >= 100 && now < 700 }), color: now => now < 100 ? [0, 0, 0] : now >= 700 ? [250, 0, 0] : [Math.round((now - 100) / 600 * 250), 0, 0] };
  const { clock, fs, recorder } = make(script);
  const info = recorder.start(12);
  await clock.advance(100);
  await recorder.before();
  recorder.step(input("hover", { ref: "@e1" }));
  await clock.advance(1500);
  const colours = [...fs.files.keys()].filter(k => k.startsWith(info.dir + "/frames/")).map(n => decodePng(fs.files.get(n)).data[0]);
  const between = colours.filter(c => c > 0 && c < 250);
  assert.ok(between.length >= 4, "frames during the animation: " + colours);
  await recorder.stop();
});

test("a step whose pixels the sampling tick already took names that frame instead of repeating it", async () => {
  const { clock, fs, recorder } = make({ status: () => ({ seq: 1, motion: false }), color: () => [7, 7, 7] });
  const info = recorder.start(12);
  await clock.advance(300);
  await recorder.before();
  recorder.step(input("hover", { ref: "@e2" }));
  await clock.advance(300);
  const done = await recorder.stop();
  assert.equal(done.frames, 1, "one frame for identical pixels");
  const rows = new TextDecoder().decode(fs.files.get(info.dir + "/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.equal(rows.find(r => r.type === "step").frame, 1);
  assert.equal(rows.find(r => r.type === "frame").action, "hover -> @e2");
});

test("a person's pointer reported by the target goes on the tape with its own time and replays as moves and clicks", async () => {
  let pending = [[2, 10, 20, 30], [1, 12, 22, 20], [3, 12, 22, 10]];
  const { clock, fs, recorder } = make({ status: () => { const real = pending; pending = []; return { seq: 1, motion: false, real }; }, color: () => [1, 1, 1] });
  await clock.advance(1000);
  await recorder.beat();
  await recorder.beat();
  const tape = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/tape.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(tape.map(t => t.params), [
    { action: "real", phase: 2, x: 10, y: 20 }, { action: "real", phase: 1, x: 12, y: 22 }, { action: "real", phase: 3, x: 12, y: 22 }]);
  assert.deepEqual(tape.map(t => t.events[0].kind), [16, 17, 18]);
  assert.deepEqual(tape.map(t => Math.round(t.t)), [970, 980, 990], "time is the reply time minus each sample's age");
  const calls = [];
  const call = async (method, params) => {
    calls.push([method, params]);
    if (method === "Lith.recordTape") return params.recId === "x" ? { id: "x", steps: tape, finalTree: "t" } : { id: "y", steps: [], finalTree: "t" };
    if (method === "Lith.recordStop") return { recId: "y", dir: "/y", anomalies: [] };
    if (method === "Lith.reload") return { revision: 1 };
    return { state: "ok", revision: 2 };
  };
  const out = await replay(call, "x", undefined, false);
  assert.deepEqual(calls.filter(c => c[0] === "Lith.interact").map(c => c[1]), [{ action: "move", x: 10, y: 20 }, { action: "click", x: 12, y: 22 }]);
  assert.equal(out.replayed, 2, "the release belongs to the click");
  assert.deepEqual([out.flattenedDrags, out.sameTree], [0, true]);
  tape[2].params.x = 90;
  const dragged = await replay(call, "x", undefined, false);
  assert.deepEqual([dragged.flattenedDrags, dragged.sameTree], [1, null], "a drag played as a click does not judge the tree");
});

test("a person's keys reach the tape in order with names, modifiers and routing flags; replay plays what T1 heard and counts the rest", async () => {
  let pending = [[20, 0x110000, 0, 40], [21, 0x110000, 0, 30], [20, 97, 0x100 | 1, 20], [21, 97, 0, 10], [20, 98, 0x400, 5]];
  const { clock, fs, recorder } = make({ status: () => { const keys = pending; pending = []; return { seq: 1, motion: false, keys }; }, color: () => [1, 1, 1] });
  await clock.advance(1000);
  await recorder.beat();
  const tape = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/tape.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(tape.map(t => t.params), [
    { action: "realkey", kind: 20, id: 0x110000, flags: 0 }, { action: "realkey", kind: 21, id: 0x110000, flags: 0 },
    { action: "realkey", kind: 20, id: 97, flags: 0x101 }, { action: "realkey", kind: 21, id: 97, flags: 0 }, { action: "realkey", kind: 20, id: 98, flags: 0x400 }]);
  assert.deepEqual(tape.map(t => Math.round(t.t)), [960, 970, 980, 990, 995]);
  const rows = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(rows.filter(r => r.type === "step").map(r => r.name), ["Enter", "Enter", "a", "a", "b"]);
  const calls = [];
  const call = async (method, params) => {
    calls.push([method, params]);
    if (method === "Lith.recordTape") return params.recId === "x" ? { id: "x", steps: tape, finalTree: "t" } : { id: "y", steps: [], finalTree: "t" };
    if (method === "Lith.recordStop") return { recId: "y", dir: "/y", anomalies: [] };
    return { state: "ok", revision: 2 };
  };
  const out = await replay(call, "x", undefined, false);
  assert.deepEqual(calls.filter(c => c[0] === "Lith.interact").map(c => c[1]),
    [{ action: "key", kind: 20, id: 0x110000, flags: 0 }, { action: "key", kind: 21, id: 0x110000, flags: 0 }, { action: "key", kind: 21, id: 97, flags: 0 }]);
  assert.deepEqual([out.replayed, out.skippedKeys, out.sameTree], [3, 2, null], "typed text and IME keys are not replayable, so the tree is not judged");
});

test("dump survives the target: probe gone, restart marks, last-N window and rebased times", async () => {
  let alive = true;
  const script = { status: () => ({ seq: 1, motion: false }), color: now => [Math.floor(now / 1000) * 20 % 255, 1, 1] };
  const { clock, fs, recorder } = make(script);
  const real = recorder.probe;
  recorder.probe = () => alive ? real() : undefined;
  for (let i = 0; i < 6; i++) {
    await recorder.before();
    recorder.step(input("click", { ref: "@e" + (i + 1) }));
    await clock.advance(5000);
  }
  alive = false;
  recorder.mark("target-exit");
  const all = await recorder.dump();
  assert.equal(all.frames, 6);
  assert.deepEqual(all.sheets, ["sheet_01.png"]);
  const last = await recorder.dump(12);
  assert.ok(last.frames >= 2 && last.frames <= 3, "last 12 s: " + last.frames);
  const trace = new TextDecoder().decode(fs.files.get(last.dir + "/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.equal(Math.min(...trace.filter(r => r.type === "frame" || r.type === "step").map(r => r.t)), 0, "times rebased to the first kept item");
  assert.ok(trace.some(r => r.type === "frame" && r.file.startsWith("frames/001_+0")));
  assert.ok(trace.some(r => r.type === "mark" && r.note === "target-exit") || last.frames > 0);
  // The session waits for the next save. The last seconds are still those of the program.
  await clock.advance(60000);
  assert.equal((await recorder.dump(12)).frames, last.frames);
  alive = true;
  let checks = 0;
  script.overflow = () => { checks++; return []; };
  await clock.advance(30001);
  recorder.mark("target-start");
  await recorder.before();
  assert.deepEqual([checks, recorder.ring.trace.marks.length], [1, 1]);
});

test("closing the gateway ends a motion recording and keeps it", { timeout: 20000 }, async () => {
  const gateway = await InspectorGateway.open(async () => ({ controlToken: "test", close: async () => {} }), 0, "", "file:///entry.ts", true, false);
  const { clock, fs, recorder } = make({ status: () => ({ seq: 1, motion: true }), color: now => [Math.floor(now / 80) % 255, 1, 1] });
  gateway.recorder = recorder;
  const { dir } = recorder.start(12);
  await clock.advance(1000);
  recorder.probe = () => undefined; // The app is gone.
  await gateway.close();
  assert.equal(recorder.recording, false);
  assert.ok(fs.files.has(dir + "/sheet_01.png"));
  await clock.advance(1000);
  assert.equal(clock.pending(), 0, "no sampling timer is left");
});

test("after a crash the next session still finds the ring on disk (offline dump)", async () => {
  const first = make({ status: () => ({ seq: 1, motion: false }), color: now => [now % 200, 2, 3] });
  for (let i = 0; i < 4; i++) {
    await first.recorder.before();
    first.recorder.step(input("hover", { ref: "@e2", x: 10 + i, y: 5 }));
    await first.clock.advance(1000);
  }
  await first.recorder.drain();
  // The driver died with the child; a new one starts on the same directory.
  const second = new Recorder(first.fs, fakeClock(), "/p/.lith/records", () => 2000);
  assert.ok(first.fs.exists("/p/.lith/records/ring-prev/trace.jsonl"), "the old ring is kept as ring-prev");
  const out = dumpFromDisk(first.fs, "/p/.lith/records", "ring-prev", undefined, 3000);
  assert.equal(out.frames, 4);
  assert.equal(out.steps, 4);
  assert.ok(first.fs.exists(out.dir + "/sheet_01.png"));
  assert.ok(first.fs.exists(out.dir + "/tape.jsonl"));
  assert.equal(second.recording, false);
  assert.equal(parseDuration("15s"), 15);
  assert.equal(parseDuration("1500ms"), 1.5);
});

test("a recording grows by what each batch adds, and what was written survives a crash", async () => {
  const { clock, fs, recorder } = make(quiet);
  const { recId, dir } = recorder.start();
  let written = 0;
  const { write, append } = fs;
  const ours = p => p.startsWith(dir) && /(tape|trace)\.jsonl/.test(p);
  fs.write = (p, d) => { if (ours(p)) written += d.length; write(p, d); };
  fs.append = (p, d) => { if (ours(p)) written += d.length; append(p, d); };
  const batch = async () => {
    written = 0;
    await pollFrameStatus(async () => ({ real: Array.from({ length: 10 }, (_, i) => [2, i, i, 10 - i]) }), recorder);
    return written;
  };
  await clock.advance(100);
  const first = await batch();
  assert.ok(first > 0);
  for (let i = 0; i < 400; i++) await batch();
  assert.ok(await batch() < first * 1.5, "the 402nd batch costs what the first did");
  assert.equal(recorder.tape(recId).steps.length, 4020);

  // The driver dies in the middle of a line. A later one reads every whole step.
  const file = dir + "/tape.jsonl";
  fs.append(file, '{"n":4021,"t":1,"params":{"action":"mo');
  const later = new Recorder(fs, fakeClock(), "/p/.lith/records", () => 2000);
  assert.deepEqual(later.tape(recId).steps.map(s => s.n), Array.from({ length: 4020 }, (_, i) => i + 1));
  // Damage anywhere else is not a torn end.
  fs.append(file, "\n");
  assert.throws(() => later.tape(recId), SyntaxError);
});

test("a failed write costs nothing once the disk takes writes again", async () => {
  const { clock, fs, recorder } = make(quiet);
  const { recId, dir } = recorder.start();
  await clock.advance(100);
  const key = id => recorder.absorb({ keys: [[20, id, 0, 0]] });
  key(97);
  const { append } = fs;
  fs.append = (p, text) => { append(p, text.slice(0, 20)); throw Error("ENOSPC"); };
  key(98);
  fs.append = append;
  key(99);
  key(100);
  assert.deepEqual(recorder.tape(recId).steps.map(s => s.params.id), [97, 98, 99, 100]);
  await recorder.stop();
  const rows = new TextDecoder().decode(fs.files.get(dir + "/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(rows.filter(r => r.type === "step").map(r => r.n), [1, 2, 3, 4]);
});

test("a crash while the ring is written leaves the ring before it", async () => {
  const { clock, fs, recorder } = make(quiet);
  await clock.advance(100);
  recorder.absorb({ keys: [[20, 97, 0, 0]] });
  const { write } = fs;
  fs.write = (p, d) => { write(p, d.slice(0, 10)); throw Error("killed"); };
  recorder.absorb({ keys: [[20, 98, 0, 0]] });
  fs.write = write;
  new Recorder(fs, fakeClock(), "/p/.lith/records", () => 2000);
  assert.equal(dumpFromDisk(fs, "/p/.lith/records", "ring-prev", undefined, 3000).steps, 1);
});

test("a recording made before recordings were appended to still replays", () => {
  const { fs, recorder } = make(quiet);
  const old = new URL("./fixtures/inspector/legacy-typing/", import.meta.url);
  for (const name of ["tape.jsonl", "final-tree.txt"]) fs.write("/p/.lith/records/typing/" + name, readFileSync(new URL(name, old)));
  const { steps, finalTree } = recorder.tape("typing");
  const lines = readFileSync(new URL("tape.jsonl", old), "utf8").trim().split("\n");
  assert.deepEqual(steps, lines.map(l => JSON.parse(l)));
  assert.ok(steps.length > 0 && finalTree);
});

test("a click that commits nothing and logs nothing is dead; one that commits a scene is not", async () => {
  const dead = make(quiet);
  await dead.recorder.before();
  dead.recorder.step(input("click", { ref: "@e1", logged: () => 0 }));
  await dead.clock.advance(300);
  await dead.recorder.drain();
  let rows = new TextDecoder().decode(dead.fs.files.get("/p/.lith/records/ring/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(rows.find(r => r.type === "step").tags, ["DEAD_CLICK"]);
  // The pointer icon moves with the click: that alone must not make it alive. A commit does.
  let seq = 1;
  const alive = make({ status: () => ({ seq, motion: false }), color: now => [now % 250, 1, 1] });
  await alive.recorder.before();
  seq = 2;
  alive.recorder.step(input("click", { ref: "@e1", logged: () => 0 }));
  await alive.clock.advance(300);
  await alive.recorder.drain();
  rows = new TextDecoder().decode(alive.fs.files.get("/p/.lith/records/ring/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(rows.find(r => r.type === "step").tags, []);
});

test("a settled target shift appears on both step and frame", async () => {
  const { clock, fs, recorder } = make({ ...quiet, shifted: true });
  await recorder.before();
  recorder.step(input("click"));
  await clock.advance(300);
  await recorder.drain();
  const rows = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  for (const type of ["step", "frame"]) assert.deepEqual(rows.find(r => r.type === type).tags, ["LAYOUT_SHIFT"]);
});

test("the tape is the physical event record and tags land in the trace", async () => {
  const { clock, fs, recorder } = make({ status: () => ({ seq: 1, motion: false }), color: () => [1, 1, 1] });
  await recorder.before();
  recorder.step(input("click", { ref: "@e4", x: 30, y: 25, hit: "#9", occluded: true, params: { action: "click", x: 30, y: 25 },
    events: [{ kind: 16, x: 30, y: 25 }, { kind: 17, x: 30, y: 25 }, { kind: 18, x: 30, y: 25 }] }));
  await clock.advance(500);
  await recorder.drain();
  const tape = JSON.parse(new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/tape.jsonl")).trim());
  assert.deepEqual(tape.params, { action: "click", x: 30, y: 25 });
  assert.deepEqual(tape.events.map(e => e.kind), [16, 17, 18]);
  const rows = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(rows.find(r => r.type === "step").tags, ["DEAD_CLICK", "OCCLUDED"]);
  assert.deepEqual(rows.find(r => r.type === "frame").tags, ["DEAD_CLICK", "OCCLUDED"]);
  assert.match(rows.find(r => r.type === "frame").file, /^frames\/001_\+0\d{3}ms_click-DEAD_CLICK\.png$/);
});

test("PointerMove steps fold into one summary and hover bursts are tagged HOVER_THRASH", async () => {
  const { clock, fs, recorder } = make({ status: () => ({ seq: 1, motion: false }), color: () => [1, 1, 1] });
  for (let i = 0; i < 5; i++) {
    recorder.step(input("move", { x: i, y: 1, hit: i % 2 ? "#2" : "#1", params: { action: "move", x: i, y: 1 } }));
    await clock.advance(30);
  }
  await clock.advance(500);
  await recorder.drain();
  const rows = new TextDecoder().decode(fs.files.get("/p/.lith/records/ring/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  const fold = rows.find(r => r.type === "pointer");
  assert.equal(fold.count, 5);
  assert.deepEqual(fold.from, [0, 1]);
  assert.ok(fold.tags.includes("HOVER_THRASH"));
  assert.equal(rows.filter(r => r.type === "step").length, 0);
});

test("replay plays the tape in order through Lith.interact and compares the final tree", async () => {
  const calls = [];
  let tree = "view\n  button Go";
  const call = async (method, params) => {
    calls.push([method, params]);
    switch (method) {
      case "Lith.recordTape": return params.recId === "orig"
        ? { id: "orig", steps: [{ n: 1, params: { action: "click", x: 3, y: 4 } }, { n: 2, params: { action: "fill", role: "textbox", name: "Q", value: "a" } }], finalTree: tree }
        : { id: params.recId, steps: [], finalTree: tree };
      case "Lith.reload": return { revision: 7 };
      case "Lith.interact": return { state: "x", revision: 8 };
      case "Lith.recordStop": return { recId: "rec-2", dir: "/d/rec-2", anomalies: ["DEAD_CLICK"], frames: 2 };
      default: return { state: "restart" };
    }
  };
  const same = await replay(call, "/p/.lith/records/orig/", undefined, true);
  assert.deepEqual(calls.filter(c => c[0] === "Lith.interact").map(c => c[1]), [{ action: "click", x: 3, y: 4 }, { action: "fill", role: "textbox", name: "Q", value: "a" }]);
  assert.deepEqual(calls.find(c => c[0] === "Lith.reload")[1], { hard: true });
  assert.deepEqual([same.replayed, same.of, same.sameTree, same.anomalies], [2, 2, true, ["DEAD_CLICK"]]);
  const part = await replay(call, "orig", 1, false);
  assert.deepEqual([part.replayed, part.sameTree], [1, null], "a partial replay does not judge the tree");
  const calls2 = calls.length;
  tree = "view";
  const diff = await replay(async (m, p) => m === "Lith.recordTape" && p.recId === "rec-2" ? { id: "rec-2", steps: [], finalTree: "view" } : m === "Lith.recordTape" ? { id: "o", steps: [], finalTree: "view\n  button Go" } : call(m, p), "o", undefined, false);
  assert.equal(diff.sameTree, false);
  assert.match(diff.diff, /line 2/);
  assert.ok(calls.length >= calls2);
});

test("replay does not act on a window that was not restarted, and ends its recording when a step fails", async () => {
  const script = (status, interact = () => ({ state: "x", revision: 8 })) => {
    const calls = [];
    return { calls, call: async (method, params) => {
      calls.push(method);
      switch (method) {
        case "Lith.recordTape": return { id: "o", steps: [{ n: 1, params: { action: "click", x: 3, y: 4 } }], finalTree: "view" };
        case "Lith.reload": return { revision: 7 };
        case "Lith.recordStart": return { recId: "rec-7" };
        case "Lith.recordStop": assert.equal(params.recId, "rec-7"); return { recId: "rec-7", dir: "/d", anomalies: [], frames: 1 };
        case "Lith.interact": return interact();
        case "Lith.awaitRevision": return status;
        default: return {};
      }
    } };
  };
  for (const [status, why] of [[{ state: "error", code: "compile", revision: 7 }, /error \(compile\)/], [{ state: "PAUSED", revision: 6 }, /PAUSED/], [{ state: "superseded", code: "source_changed", revision: 7 }, /superseded/]]) {
    const { calls, call } = script(status);
    await assert.rejects(replay(call, "o", undefined, true), why);
    assert.ok(!calls.includes("Lith.recordStart") && !calls.includes("Lith.interact"), calls.join());
  }
  const { calls, call } = script({ state: "restart", revision: 7 }, () => { throw new Error("Node not found"); });
  await assert.rejects(replay(call, "o", undefined, true), /Node not found/);
  assert.equal(calls.at(-1), "Lith.recordStop");
});

test("a recording that cannot be written does not keep the recorder busy, and one is stopped by its own name only", async () => {
  const { fs, recorder } = make(quiet);
  const { write } = fs;
  fs.write = () => { throw new Error("ENOSPC"); };
  assert.throws(() => recorder.start(), /ENOSPC/);
  assert.equal(recorder.recording, false);
  fs.write = write;
  const { recId } = recorder.start();
  await assert.rejects(recorder.stop("rec-other"), /No such recording/);
  assert.equal(recorder.recording, true);
  assert.equal((await recorder.stop(recId)).recId, recId);
});

test("record dump --prev reads the previous session's ring beside a live session", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "lith-record-prev-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const host = { ...createNodeCliHost(), background: undefined }; // the rings are written before the recorder goes on
  host.cwd = () => dir;
  host.watchSupport.library = () => "";
  host.watchSupport.acquireDevSession = () => { throw new Error("held by lith dev"); };
  mkdirSync(join(dir, ".lith/records"), { recursive: true });
  for (const key of ["previous", "now"]) {
    const recorder = new Recorder(recordFs(host), fakeClock(), join(dir, ".lith/records"), () => 1000);
    recorder.mark(key);
    recorder.step(input("press", { params: { action: "press", value: key } }));
    await recorder.drain();
  }
  writeFileSync(join(dir, ".lith/dev.lock"), "");
  writeFileSync(join(dir, ".lith/dev.json"), JSON.stringify({ host: "127.0.0.1", port: 1, pid: process.pid, controlToken: "a".repeat(64) }));
  host.control = { ...host.control, connect: (_url, _timeout, open, message) => {
    queueMicrotask(open);
    return { close() {}, send: text => { const { id, method } = JSON.parse(text); queueMicrotask(() => message(JSON.stringify({ jsonrpc: "2.0", id, result: { live: method } }))); } };
  } };
  assert.deepEqual(await inspectOrOffline(host, host.watchSupport, ["record", "dump"]), { live: "Lith.recordDump" });
  const out = await inspectOrOffline(host, host.watchSupport, ["record", "dump", "--prev"]);
  const trace = readFileSync(join(out.dir, "trace.jsonl"), "utf8");
  assert.match(trace, /previous/);
  assert.doesNotMatch(trace, /now/);
});

test("pre-dispatch slow frames stay visible without tagging the next input, even on the first step", async () => {
  for (const during of [33_334, 33_335]) {
    const { recorder, clock, fs } = make(quiet);
    const { dir } = recorder.start();
    recorder.absorb({ frame: 1, seq: 1, motion: false, slowUs: 80_000 });
    await recorder.before();
    recorder.absorb({ frame: 2, seq: 2, motion: false, slowUs: during });
    recorder.step(input("press"));
    await clock.advance(300);
    await recorder.drain();
    const rows = new TextDecoder().decode(fs.files.get(dir + "/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
    assert.equal(rows.find(r => r.type === "mark").note, "slow frame before input: 80000 us");
    const step = rows.find(r => r.type === "step");
    assert.equal(step.slowUs, during);
    assert.deepEqual(step.tags, during === 33_335 ? ["JANK"] : []);
  }
});

/** `later` over a memory disk: an operation takes effect when `turn` lets it, in the order they were asked for. */
function slowDisk(fs) {
  const waiting = [];
  const later = name => (...args) => new Promise((resolve, reject) => waiting.push(() => { try { resolve(fs[name](...args)); } catch (e) { reject(e); } }));
  fs.later = { write: later("write"), append: later("append"), rename: later("rename"), remove: later("remove") };
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r)); };
  return {
    waiting,
    async turn() { waiting.shift()?.(); await settle(); },
    async all() { while (waiting.length) await this.turn(); },
  };
}

test("a disk that does not answer holds up no sample, no note and no interaction; what it missed is written in order once it does", async () => {
  const { clock, fs, recorder } = make({ status: () => ({ seq: 1, motion: true }), color: now => [Math.floor(now / 80) % 255, 1, 1] });
  const disk = slowDisk(fs);
  const { recId, dir } = recorder.start(12);
  await clock.advance(500);
  for (let i = 0; i < 50; i++) recorder.mark("slow rpc " + i);
  await recorder.before();
  recorder.step(input("click"));
  await clock.advance(500);
  assert.equal(disk.waiting.length, 1, "one operation at a time");
  assert.ok(![...fs.files.keys()].some(k => k.startsWith(dir + "/frames/")), "nothing is written yet");
  let summary;
  recorder.stop().then(s => { summary = s; });
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  assert.equal(summary, undefined, "stop waits for the frames it reports");
  const count = () => disk.waiting.length;
  let operations = 0;
  while (count()) { operations++; await disk.turn(); }
  assert.ok(summary.frames >= 11, "every tick of the second was taken: " + summary.frames);
  assert.ok(operations < 40, "50 notes are not 50 rewrites: " + operations);
  const rows = new TextDecoder().decode(fs.files.get(dir + "/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(rows.filter(r => r.type === "mark").map(r => r.note), Array.from({ length: 50 }, (_, i) => "slow rpc " + i));
  for (const f of rows.filter(r => r.type === "frame")) assert.ok(fs.files.has(dir + "/" + f.file), f.file);
  assert.equal(recorder.tape(recId).steps.length, 1);
});

test("a frame the disk refuses is no frame, and the writes behind it go on", async () => {
  const { clock, fs, recorder } = make({ status: () => ({ seq: 1, motion: false }), color: now => [now % 200, 2, 3] });
  const disk = slowDisk(fs);
  const { dir } = recorder.start();
  const click = async () => { await recorder.before(); recorder.step(input("click")); await clock.advance(1000); };
  const { write } = fs;
  fs.write = (p, d) => { if (p.startsWith(dir + "/frames/001")) throw Error("ENOSPC"); write(p, d); };
  await click();
  await disk.all();
  await click();
  await disk.all();
  const rows = new TextDecoder().decode(fs.files.get(dir + "/trace.jsonl")).trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(rows.filter(r => r.type === "step").map(r => r.n), [1, 2]);
  assert.deepEqual(rows.filter(r => r.type === "frame").map(r => r.n), [2]);
  // The driver dies after a row and before its frame.
  await click();
  await disk.all();
  const last = [...fs.files.keys()].filter(k => k.startsWith("/p/.lith/records/ring/frames/")).at(-1);
  fs.files.delete(last);
  assert.equal(dumpFromDisk(fs, "/p/.lith/records", "ring", undefined, 3000).frames, 2);
});

test("a full motion recording takes no more frames", async () => {
  const { MOTION_MAX_BYTES } = await import("../src/driver/inspector/recorder.ts");
  let colour = 0;
  const { clock, fs, recorder } = make({ status: () => ({ seq: 1, motion: false }), color: () => [colour++ % 250, 0, 0] });
  const info = recorder.start(12);
  const frames = () => [...fs.files.keys()].filter(k => k.startsWith(info.dir + "/frames/")).length;
  await clock.advance(500);
  const before = frames();
  assert.ok(before > 1);
  recorder.active.written = MOTION_MAX_BYTES;
  await clock.advance(1000);
  assert.ok(frames() <= before + 1, "frames after the limit: " + (frames() - before));
  await recorder.stop();
  assert.match(new TextDecoder().decode(fs.files.get(info.dir + "/trace.jsonl")), /the recording is full/);
});

test("replay refuses a directory that is not one of the session's records", async () => {
  await assert.rejects(replay(async () => ({ id: "o", steps: [] }), "/elsewhere/saved/rec-1", undefined, false), /Only a record of this session/);
});

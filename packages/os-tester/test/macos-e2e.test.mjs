import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { openOsSession, osAccess, refusal, changedPixels, pixelDiff, decodePng, assertLatencyBudgetCheck } from "../src/index.ts";

const mac = process.platform === "darwin";
const access = mac ? await osAccess() : null;
const refused = access && refusal(access);
const timing = { skip: access?.presents === false && "NOT RUN: no presented times: Metal reports every frame of a plain window as not shown" };

describe("real-window OS input and presentation", {
  skip: mac ? refused !== null && `NOT RUN: ${refused}` : "requires macOS, Metal and OS event injection access",
  concurrency: false,
}, () => {
  let app, dir;
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "lapis-os-"));
    app = await openOsSession({ executable: nativeLith(), args: [], targetFps: 60, windowSize: { width: 640, height: 480 } });
  });
  after(async () => {
    await app?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  async function shot() {
    const path = join(dir, "scene.png");
    await app.capturePng(path);
    return readFileSync(path);
  }
  const mode = async name => {
    await app.click(name === "tiles" ? 245 : 200, 15);
  };
  const churnStep = () => app.click(290, 15, { expectFrame: false });
  const churnClear = () => app.click(335, 15, { expectFrame: false });
  const churnFinal = () => app.click(380, 15, { expectFrame: false });
  const scroll = (count, delayMs = 16) => Array.from({ length: count }, (_, i) => ({
    dx: 0, dy: i === count - 1 ? 0 : -7, delayMs,
    phase: i === 0 ? "began" : i === count - 1 ? "ended" : "changed",
  }));
  // Where Metal does not say that a frame was shown, the window itself has to show the change
  async function changing(part, act, changed = (a, b) => changedPixels(a, b) > 0) {
    if (!timing.skip) return act();
    const before = app.windowPicture(part);
    const result = await act();
    const deadline = performance.now() + 2000;
    while (!changed(before, app.windowPicture(part))) assert(performance.now() <= deadline, "the window does not show the change");
    return result;
  }
  const scene = [160, 140, 320, 200];
  async function waitFor(check, ms = 2000) {
    const deadline = performance.now() + ms;
    for (;;) {
      const s = await app.snapshot();
      assert(performance.now() <= deadline, "condition timed out " + JSON.stringify(s));
      if (check(s)) return s;
      await delay(10);
    }
  }
  async function idle(occluded, budget, ms = 1000) {
    await app.setWindowOccluded(occluded);
    try {
      await delay(150);
      return await app.assertQuiescent(ms, budget);
    } catch (error) {
      // The window is still at rest: the stacks of the program show what wakes it
      const file = join(dir, "stacks.txt"), { stderr } = spawnSync("/usr/bin/sample", [String(app.pid), "3", "-file", file], { encoding: "utf8" });
      const text = existsSync(file) ? readFileSync(file, "utf8") : stderr;
      assert.fail(error.message + "\n" + text.slice(Math.max(0, text.indexOf("Call graph:"))).split("Binary Images:")[0]);
    } finally {
      if (occluded) await app.setWindowOccluded(false);
    }
  }

  test("A1 one click wakes one to three frames", async () => {
    await delay(200);
    await app.assertQuiescent(500);
    const before = await app.snapshot();
    const blue = ({ data: [r, , b] }) => b > 200 && r < 80, red = ({ data: [r, , b] }) => r > 200 && b < 80;
    await changing([80, 30, 1, 1], () => app.click(80, 30, { expectFrame: true }), (a, b) => blue(a) && red(b));
    await delay(150);
    const after = await app.snapshot();
    const frames = after.framesDrawn - before.framesDrawn;
    assert(frames >= 1 && frames <= 3, JSON.stringify(after));
    assert.equal(after.tsEventsDelivered.click - before.tsEventsDelivered.click, 1);
    assert.equal(after.osEventsReceived.click - before.osEventsReceived.click, 1);
  });

  test("A2 visible and occluded windows do no idle work", async () => {
    await idle(false);
    await idle(true);
  });

  test("A3 phased pixel scroll and momentum reach a plain View and change pixels", async () => {
    await mode("plain");
    await delay(100);
    const png = await shot();
    const before = await app.snapshot();
    await changing(scene, () => app.trackpadScroll(320, 240, [...scroll(12),
      ...Array.from({ length: 5 }, () => ({ phase: "momentum", dx: 0, dy: -4, delayMs: 16 })),
      { phase: "momentumEnded", dx: 0, dy: 0 }]));
    const after = await waitFor(s => s.tsEventsDelivered.scrolledY - before.tsEventsDelivered.scrolledY === 11 * -7 + 5 * -4);
    // The system joins wheel events that wait for a slow machine and keeps their sum. How many arrive says something only on one that has
    // a display to keep up with
    if (!timing.skip) {
      assert(after.osEventsReceived.wheelTrackpad - before.osEventsReceived.wheelTrackpad >= 15);
      assert(after.tsEventsDelivered.wheel - before.tsEventsDelivered.wheel >= 15);
    }
    assert(pixelDiff(png, await shot()) > 0);
  });

  test("A4 eight magnifications are eight steps of one pinch, which has the expected scale", async () => {
    await mode("plain");
    await delay(100);
    const png = await shot();
    const before = await app.snapshot();
    await changing(scene, () => app.trackpadPinch(320, 240, Array(8).fill(0.05), 24));
    await delay(100);
    const after = await waitFor(s => Math.abs(s.tsEventsDelivered.pinched - before.tsEventsDelivered.pinched - 8 * 0.05) < 0.001);
    assert.equal(after.tsEventsDelivered.wheel, before.tsEventsDelivered.wheel);
    // As for the wheel in A3: joined steps keep their sum, but make another scale
    if (!timing.skip) {
      // The host also receives zero-delta begin/end phase markers.
      assert(after.osEventsReceived.magnify - before.osEventsReceived.magnify >= 8);
      assert.equal(after.tsEventsDelivered.pinch - before.tsEventsDelivered.pinch, 8);
      assert(Math.abs(after.tsEventsDelivered.zoomScale - 1.05 ** 8) < 0.001);
    }
    assert(pixelDiff(png, await shot()) > 0);
  });

  test("A5 cancelled images drain within 500ms and a fresh image renders", async () => {
    const base = await app.snapshot();
    let busy = false;
    for (let i = 0; i < 20; i++) {
      await churnStep();
      await delay(18);
      const s = await app.snapshot();
      busy ||= s.imageWorkersOccupied > 0 || s.pendingImages > 0;
    }
    await churnClear();
    const drained = s => s.imageWorkersOccupied === 0 && s.pendingImages === 0 && s.imageLeaseBytes <= base.imageLeaseBytes;
    const empty = await waitFor(drained, 500);
    assert(busy, "never observed image work");
    await churnFinal();
    await waitFor(s => s.imageUploads > empty.imageUploads && s.pendingImages === 0);
    await delay(80);
    const { w, h, data } = decodePng(await shot());
    const p = (Math.floor(h * 32 / 480) * w + Math.floor(w * 608 / 640)) * 4;
    assert(data[p] > 0 && data[p] < 255 && data[p + 2] > 0, "empty final image slot");
    await churnClear();
    await waitFor(s => drained(s) && s.imageReleases > empty.imageReleases, 500);
  });

  test("A6 thirty steps preserve all twelve uploaded tiles", async () => {
    await app.resetTelemetry();
    await mode("tiles");
    const ready = await waitFor(s => s.imageLeaseBytes >= 12 * 16384 && s.imageUploads >= 5 && !s.pendingImages && !s.imageWorkersOccupied);
    const png = await shot();
    await changing(scene, () => app.trackpadScroll(320, 240, scroll(30).map(step => ({ ...step, dy: step.dy ? -16 : 0 }))));
    await delay(100);
    const end = await waitFor(s => s.imageUploads >= 12 && !s.pendingImages && !s.imageWorkersOccupied);
    assert(end.tsEventsDelivered.wheel > ready.tsEventsDelivered.wheel);
    assert(pixelDiff(png, await shot()) > 0);
    assert.equal(end.imageUploads, 12);
    assert.equal(end.imageReleases, ready.imageReleases);
  });

  test("B1 click-to-present P95 and maximum after five warmups", timing, async () => {
    for (let i = 0; i < 5; i++) await app.click(80, 30, { expectFrame: true });
    const before = await app.snapshot();
    await app.resetTelemetry();
    for (let i = 0; i < 30; i++) await app.click(80, 30, { expectFrame: true });
    const s = await app.snapshot();
    assert.equal(s.sampleCount, 30, JSON.stringify(s));
    assert.equal(s.tsEventsDelivered.click - before.tsEventsDelivered.click, 30);
    assertLatencyBudgetCheck(s, { clickToPresentP95Ms: 33.3, clickToPresentMaxMs: 80 });
  });

  for (const kind of ["scroll", "pinch"]) {
    test("B2–B4 two seconds of continuous " + kind, timing, async t => {
      await mode("tiles");
      await delay(200);
      const before = await app.snapshot();
      await app.resetTelemetry();
      const start = performance.now();
      const s = kind === "scroll" ? await app.trackpadScroll(320, 240, scroll(128)) :
        await app.trackpadPinch(320, 240, Array.from({ length: 128 }, (_, i) => i % 2 ? -0.05 : 0.05), 16);
      assert(performance.now() - start >= 2000);
      const moved = kind === "scroll" ? "wheel" : "pinch";
      assert(s.tsEventsDelivered[moved] - before.tsEventsDelivered[moved] >= 120, JSON.stringify(s));
      assert(s.framesPresented >= 60, JSON.stringify(s));
      await t.test("B2 T1", () => assertLatencyBudgetCheck(s, { t1FrameP95Ms: 6, t1FrameP99Ms: 12 }));
      await t.test("B3 T0", () => assertLatencyBudgetCheck(s, { t0FrameP95Ms: 4, t0FrameP99Ms: 8 }));
      await t.test("B4 hitch and intervals", () => assertLatencyBudgetCheck(s, { maxHitchMsPerSec: 5 }));
    });
  }

  test("B5 visible and occluded CPU", async t => {
    // In one second a few wake-ups of the system decide; five say how the program rests
    for (const [occluded, maxCpuPercent] of [[false, 0.5], [true, 0.2]])
      t.diagnostic(`${occluded ? "occluded" : "visible"}: ${await idle(occluded, { maxCpuPercent }, 5000)} % CPU, limit ${maxCpuPercent} %`);
  });
});

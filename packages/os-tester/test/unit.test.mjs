import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clickCompletion, gestureCompletion, keyCompletion, modifiers, osAccess, refusal } from "../src/session.ts";
import { encodePng } from "../../compiler/src/driver/inspector/png.ts";
import { skipKind } from "../../../tools/gates/test-skips.mjs";
import { pixelDiff, percentile, assertHitchRatio, assertLatencyBudgetCheck, assertQuiescentBudget } from "../src/index.ts";

test("nearest rank, including tails and exact ranks, preserves input", () => {
  const samples = Object.freeze(Array.from({ length: 30 }, (_, i) => 30 - i));
  assert.equal(percentile(samples, 50), 15);
  assert.equal(percentile(samples, 95), 29);
  assert.equal(percentile(samples, 99), 30);
  assert.equal(percentile(samples, 100), 30);
  assert.equal(percentile([4], 1), 4);
  for (const p of [0, -1, NaN, 101]) assert.throws(() => percentile(samples, p));
  assert.throws(() => percentile([], 95));
  assert.throws(() => percentile([NaN], 95));
});

test("hitch ratio is strict and a single >34ms interval fails independently", () => {
  assertHitchRatio(4.999, 0);
  for (const n of [5, 6, NaN, -1]) assert.throws(() => assertHitchRatio(n, 0));
  assert.throws(() => assertHitchRatio(0, 1), /intervalsOver34Ms/);
});

test("idle checks include unsuccessful drawable attempts and inspector work", () => {
  const idle = { framesPresented: 0, drawableAttempts: 0, drawablesAcquired: 0, inspectPollFull: 0, cpuPercent: 0.2 };
  assertQuiescentBudget(idle);
  for (const key of ["framesPresented", "drawableAttempts", "drawablesAcquired", "inspectPollFull"])
    assert.throws(() => assertQuiescentBudget({ ...idle, [key]: 1 }), new RegExp(key));
  assertQuiescentBudget({ ...idle, framesPresented: 1 }, { maxFrames: 1, maxCpuPercent: 0.5 });
  assert.throws(() => assertQuiescentBudget(idle, { maxCpuPercent: 0.2 }), /cpuPercent/);
});

const worstStageBreakdown = { osToT0: 2, t0ToT1: 3, t1UiAndLayout: 4, t0GpuSubmit: 5, gpuPresent: 66, total: 80 };
const snapshot = { sampleCount: 30, telemetryOverflows: 0, eventLatencyP95Ms: 33.3,
  eventLatencyMaxMs: 80, worstStageBreakdown };
test("inclusive click limits and complete failure diagnostics", () => {
  const budget = { clickToPresentP95Ms: 33.3, clickToPresentMaxMs: 80 };
  assertLatencyBudgetCheck(snapshot, budget);
  for (const change of [{ eventLatencyP95Ms: 33.4 }, { eventLatencyMaxMs: 81 }, { sampleCount: 0 }, { telemetryOverflows: 1 }]) {
    assert.throws(() => assertLatencyBudgetCheck({ ...snapshot, ...change }, budget), error =>
      error.message.includes("worstStageBreakdown=" + JSON.stringify(worstStageBreakdown)));
  }
});

test("frame tails use frame timings independently of click samples", () => {
  const limits = { t1FrameP95Ms: 6, t1FrameP99Ms: 12, t0FrameP95Ms: 4, t0FrameP99Ms: 8 };
  const frames = { ...snapshot, sampleCount: 0, ...limits };
  assertLatencyBudgetCheck(frames, limits);
  for (const key of Object.keys(limits))
    assert.throws(() => assertLatencyBudgetCheck({ ...frames, [key]: limits[key] + 0.01 }, limits), new RegExp(key));
});

test("PNG comparison counts a changed pixel once and rejects resized frames", () => {
  const frame = (r, w = 1) => encodePng({ w, h: 1, data: new Uint8Array(w * 4).fill(r) });
  assert.equal(pixelDiff(frame(4), frame(4)), 0);
  assert.equal(pixelDiff(frame(4), frame(9)), 1);
  assert.throws(() => pixelDiff(frame(4), frame(4, 2)));
});

test("modifier objects and legacy lists use the native bit mask", () => {
  assert.equal(modifiers(), 0);
  assert.equal(modifiers({ meta: true, shift: true, ctrl: false }), 9);
  assert.equal(modifiers(["shift", "ctrl", "alt", "meta"]), 15);
  assert.throws(() => modifiers(["unknown"]));
});

test("idle clicks settle only after the last mouse-up and a quiet interval", () => {
  const before = { osEventsReceived: { click: 3 }, framesDrawn: 7, sampleCount: 2 };
  const done = clickCompletion(before, 2);
  assert.equal(done({ ...before, osEventsReceived: { click: 4 } }, 0), false);
  const received = { ...before, osEventsReceived: { click: 5 } };
  assert.equal(done(received, 100), false);
  assert.equal(done(received, 159), false);
  assert.equal(done(received, 160), true);
  const strict = clickCompletion(before, 2, true);
  assert.equal(strict(received, 0), false);
  assert.equal(strict(received, 3000), false);
});

test("a repaint requires a presentation sample unless explicitly disabled", () => {
  const before = { osEventsReceived: { click: 0 }, framesDrawn: 0, sampleCount: 0 };
  const received = { ...before, osEventsReceived: { click: 1 } };
  const painted = { ...received, framesDrawn: 1 };
  for (const mode of [undefined, true, false]) {
    const done = clickCompletion(before, 1, mode);
    assert.equal(done(received, 0), false);
    assert.equal(done(painted, 80), mode === false);
    assert.equal(done({ ...painted, sampleCount: 1 }, 90), true);
  }
  const untimed = clickCompletion(before, 1, true, false);
  assert.equal(untimed(received, 3000), false);
  assert.equal(untimed(painted, 0), true);
});

test("non-click gestures wait for their matching osEventsReceived counter as well as a presented frame", () => {
  const base = {
    osEventsReceived: { click: 1, wheelDiscrete: 0, wheelTrackpad: 5, magnify: 2, key: 3, keyUp: 3 },
    framesDrawn: 10,
    sampleCount: 1,
  };
  const unrelatedFrame = { ...base, framesDrawn: 11 };

  const scrollDone = gestureCompletion("scroll", base, { steps: [{ dx: 0, dy: -5, phase: "changed" }] });
  assert.equal(scrollDone(unrelatedFrame, 100), false);
  assert.equal(scrollDone({ ...unrelatedFrame, osEventsReceived: { ...base.osEventsReceived, wheelTrackpad: 6 } }, 100), true);

  const pinchDone = gestureCompletion("pinch", base, { magnifications: [0.05, 0.05] });
  assert.equal(pinchDone(unrelatedFrame, 100), false);
  assert.equal(pinchDone({ ...unrelatedFrame, osEventsReceived: { ...base.osEventsReceived, magnify: 3 } }, 100), false);
  assert.equal(pinchDone({ ...unrelatedFrame, osEventsReceived: { ...base.osEventsReceived, magnify: 4 } }, 100), true);
  const joined = gestureCompletion("pinch", base, { magnifications: [0.05, 0.05] }, undefined, false);
  assert.equal(joined(unrelatedFrame, 100), false);
  assert.equal(joined({ ...unrelatedFrame, osEventsReceived: { ...base.osEventsReceived, magnify: 3 } }, 100), true);

  const dragDone = gestureCompletion("drag", base, {});
  assert.equal(dragDone(unrelatedFrame, 100), false);
  assert.equal(dragDone({ ...unrelatedFrame, osEventsReceived: { ...base.osEventsReceived, click: 2 } }, 100), true);
});

test("keyCompletion waits for keyUp delivery instead of returning immediately on zero keyDown count", () => {
  const before = { osEventsReceived: { click: 0, wheelDiscrete: 0, wheelTrackpad: 0, magnify: 0, key: 4, keyUp: 3 } };
  const upDone = keyCompletion(before, 0, 1);
  assert.equal(upDone(before), false);
  assert.equal(upDone({ osEventsReceived: { ...before.osEventsReceived, key: 5, keyUp: 3 } }), false);
  assert.equal(upDone({ osEventsReceived: { ...before.osEventsReceived, key: 4, keyUp: 4 } }), true);

  const tapDone = keyCompletion(before, 1, 1);
  assert.equal(tapDone({ osEventsReceived: { ...before.osEventsReceived, key: 5, keyUp: 3 } }), false);
  assert.equal(tapDone({ osEventsReceived: { ...before.osEventsReceived, key: 5, keyUp: 4 } }), true);
});

test("a refusal of the system is a missing environment, not a failure", () => {
  for (const presents of [true, null, undefined]) assert.equal(refusal({ preflight: true, screenLocked: false, presents }), null);
  // Metal gives no times: only a picture that has what was drawn lets the test run
  assert.equal(refusal({ preflight: true, presents: false, shown: true }), null);
  for (const access of [{ preflight: false }, { preflight: true, screenLocked: true }, { preflight: true, presents: false }])
    assert.equal(skipKind("NOT RUN: " + refusal(access), "darwin", {}), "environment");
});

test("the system is asked once, so the session cannot refuse what the test was let through for", { skip: process.platform === "win32" && "Linux only" }, async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "os-access-"));
  const helper = join(dir.path, "helper");
  // gives no clear answer first, and a refusal after that
  writeFileSync(helper, `#!/bin/sh
read line
if [ -e "$0.asked" ]; then presents=false; else presents=null; fi
: > "$0.asked"
echo "{\\"ok\\":true,\\"preflight\\":true,\\"presents\\":$presents}"
`, { mode: 0o755 });
  assert.equal(refusal(await osAccess(helper)), null);
  assert.equal(refusal(await osAccess(helper)), null);
});

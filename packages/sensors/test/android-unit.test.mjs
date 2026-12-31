// @lapisui/sensors on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";

import { orientationOf } from "../src/host/android-map.ts";

test("display rotations map onto the contract's orientations", () => {
  assert.deepEqual([0, 1, 2, 3, 4, -1].map(r => orientationOf(r)), ["portrait-primary", "landscape-primary", "portrait-secondary", "landscape-secondary", null, null]);
  // a tablet that is landscape by nature: the same turns, one name further on
  assert.deepEqual([0, 1, 2, 3].map(r => orientationOf(r, true)), ["landscape-primary", "portrait-secondary", "landscape-secondary", "portrait-primary"]);
});

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("orientations() removes abort listeners after each poll timer tick", async () => {
  const { host } = await androidHost(new URL("../src/host/android.ts", import.meta.url), `
    export const LapisHost = {}, LapisSensors = {};
    const display = { getRotation: () => 0, getWidth: () => 1080, getHeight: () => 2400, close() {} };
    const wm = { getDefaultDisplay: () => display, close() {} };
    export const applicationContext = () => ({ getSystemService: () => wm });
  `);
  let added = 0;
  let removed = 0;
  let ticks = 0;
  const enoughTicks = Promise.withResolvers();
  const origAdd = AbortSignal.prototype.addEventListener;
  const origRemove = AbortSignal.prototype.removeEventListener;
  const origSetTimeout = globalThis.setTimeout;
  AbortSignal.prototype.addEventListener = function (...args) {
    if (args[0] === "abort") added++;
    return origAdd.apply(this, args);
  };
  AbortSignal.prototype.removeEventListener = function (...args) {
    if (args[0] === "abort") removed++;
    return origRemove.apply(this, args);
  };
  globalThis.setTimeout = (fn, _ms, ...args) => origSetTimeout(() => {
    fn(...args);
    if (++ticks >= 5) enoughTicks.resolve();
  }, 0);
  try {
    const feed = host.orientations();
    const it = feed[Symbol.asyncIterator]();
    const first = await it.next();
    assert.equal(first.value, "portrait-primary");
    await enoughTicks.promise;
    await feed.close();
    assert.ok(added >= 5, `expected >= 5 poll ticks, got ${added} adds`);
    // At most 1 listener may be consumed by abort itself (once: true); every earlier tick must have removed its listener.
    assert.ok(added - removed <= 1, `leaked abort listeners: added=${added}, removed=${removed}`);
  } finally {
    AbortSignal.prototype.addEventListener = origAdd;
    AbortSignal.prototype.removeEventListener = origRemove;
    globalThis.setTimeout = origSetTimeout;
  }
});

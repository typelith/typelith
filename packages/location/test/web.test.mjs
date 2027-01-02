import { test } from "node:test";
import assert from "node:assert/strict";
import * as location from "../src/host/web.ts";
import * as background from "../src/host/background/unsupported.ts";

const point = { coords: { latitude: 3, longitude: 4, accuracy: 5 }, timestamp: 6 };
test("foreground denial and background isolation", async () => {
  navigator.geolocation = { getCurrentPosition(ok, error) { error({ code: 1 }); } };
  assert.deepEqual(await location.permission.request(), { state: "denied", scope: "none", accuracy: "reduced" });
  await assert.rejects(background.permission.request(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(background.watch()[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(background.crossings()[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
});

test("a grant with no position to be had is still a grant", async () => {
  let options;
  navigator.geolocation = { getCurrentPosition(ok, error, opts) { options = opts; error({ code: 2 }); } };
  navigator.permissions = { query: async () => ({ state: "granted" }) };
  assert.deepEqual(await location.permission.request(), { state: "granted", scope: "foreground", accuracy: "reduced" });
  assert.equal(options.timeout, 30000);
  navigator.permissions = { query: async () => ({ state: "prompt" }) };
  await assert.rejects(location.permission.request(), { code: "HARDWARE_UNAVAILABLE" });
});

test("watch releases once, wakes a blocked reader, and ends on { signal }", async () => {
  let emit;
  const cleared = [];
  navigator.geolocation = {
    watchPosition(ok, error, opts) {
      assert.deepEqual(opts, { enableHighAccuracy: true, timeout: 500 });
      emit = ok;
      return 7;
    },
    clearWatch(id) { cleared.push(id); },
  };
  const feed = location.watch({ highAccuracy: true, timeoutMs: 500 });
  const iterator = feed[Symbol.asyncIterator]();
  emit(point);
  assert.deepEqual((await iterator.next()).value, { latitude: 3, longitude: 4, accuracyMeters: 5, epochMs: 6 });
  const pending = iterator.next();
  await feed[Symbol.asyncDispose]();
  emit(point);
  assert.equal((await pending).done, true);
  await feed.close();
  assert.deepEqual(cleared, [7]);

  cleared.length = 0;
  const ac = new AbortController();
  const signaled = location.watch({ highAccuracy: true, timeoutMs: 500, signal: ac.signal });
  const waiting = signaled[Symbol.asyncIterator]().next();
  ac.abort();
  assert.equal((await waiting).done, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(cleared, [7]);
});

test("a slow reader gets the last point, a timeout is not the end, a withdrawn permission is", async () => {
  let ok, error;
  const cleared = [];
  navigator.geolocation = { watchPosition(o, e) { ok = o; error = e; return 9; }, clearWatch(id) { cleared.push(id); } };
  const feed = location.watch();
  const iterator = feed[Symbol.asyncIterator]();
  for (const timestamp of [1, 2, 3]) ok({ ...point, timestamp });
  assert.equal((await iterator.next()).value.epochMs, 3);
  error({ code: 3 });
  assert.deepEqual(cleared, []);
  ok({ ...point, timestamp: 4 });
  assert.equal((await iterator.next()).value.epochMs, 4);
  error({ code: 1 });
  await assert.rejects(iterator.next(), { code: "PERMISSION_DENIED" });
  assert.deepEqual(cleared, [9]);
});

test("watch without geolocation throws UNSUPPORTED_OS on first read and not before", async () => {
  navigator.geolocation = undefined;
  const feed = location.watch();
  await assert.rejects(feed[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OS" });
});

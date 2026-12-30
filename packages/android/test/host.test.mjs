import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { androidHost } from "../test-support/host.mjs";

const PACKAGES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function findAndroidHosts(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "gen") continue;
      findAndroidHosts(full, out);
    } else if (entry.name === "android.ts" && full.includes("/src/host/")) {
      out.push(full);
    }
  }
  return out;
}

test("androidHost matches both ./android-bridge.js and ../android-bridge.js imports across all host fixtures", async () => {
  // 1. Verify every Android host's bridge import specifier matches endsWith("/android-bridge.js")
  const hosts = findAndroidHosts(PACKAGES_DIR);
  const bridgeRe = /from\s+["']([^"']*android-bridge\.js)["']/g;
  let checked = 0;
  for (const file of hosts) {
    const src = readFileSync(file, "utf8");
    for (const match of src.matchAll(bridgeRe)) {
      const spec = match[1];
      assert.ok(spec.endsWith("/android-bridge.js"), `${file} imports ${spec}`);
      checked++;
    }
  }
  assert.ok(checked >= 20, `expected >= 20 android-bridge.js imports, found ${checked}`);

  // 2. Verify live resolution of ./android-bridge.js (clipboard) and ../android-bridge.js (device/power)
  const { host: clip } = await androidHost(new URL("../../clipboard/src/host/android.ts?test=r2-bridge", import.meta.url), `
    export const applicationContext = () => ({ getSystemService: () => ({ getPrimaryClipDescription: () => undefined, close() {} }) });
    export const BitmapFactory = {}, Build_VERSION = {}, ByteArrayOutputStream = {}, ClipData = {}, ClipData_Item = {}, ClipboardManager = {}, LapisFileProvider = {}, PersistableBundle = {}, Uri = {};
  `);
  assert.equal(await clip.has("text"), false);

  const { host: power } = await androidHost(new URL("../../device/src/host/power/android.ts?test=r2-bridge", import.meta.url), `
    export const applicationContext = () => ({ getSystemService: () => undefined, registerReceiver: () => undefined });
    export const BatteryManager = {}, Build_VERSION = {}, Intent = {}, IntentFilter = {}, LapisWindow = {}, Lith_android_content_BroadcastReceiver = {}, PowerManager = {};
  `);
  assert.equal(typeof power.powerStatus, "function");
});

test("abort ends the reading of a document whose provider does not answer, and releases it once", async () => {
  const { ContentUriSource } = await import("../src/document.ts");
  const document = () => {
    const calls = [], waiting = [];
    return { calls, waiting, open(done) { calls.push("open"); waiting.push(done); }, read(max, done) { calls.push("read"); waiting.push(done); }, release() { calls.push("release"); }, async close() { calls.push("close"); } };
  };
  const source = d => new ContentUriSource(() => d, { async close() {} }, "a", "text/plain", null);
  const reason = new Error("stop"), turn = () => new Promise(resolve => setImmediate(resolve));
  const start = async (d, signal) => {
    const opened = source(d).openStream({ signal });
    await turn();
    d.waiting.shift()();
    return (await opened).getReader();
  };

  let caller = new AbortController(), d = document();
  const opening = source(d).openStream({ signal: caller.signal });
  await turn();
  caller.abort(reason);
  await assert.rejects(opening, reason);
  assert.deepEqual(d.calls, ["open", "release", "close"], "while it opens");

  caller = new AbortController(), d = document();
  let reader = await start(d, caller.signal);
  const pending = reader.read();
  await turn();
  caller.abort(reason);
  await assert.rejects(pending, reason);
  d.waiting.shift()(new Uint8Array(3)); // too late
  await turn();
  await assert.rejects(reader.read(), reason);
  assert.deepEqual(d.calls, ["open", "read", "release", "close"], "while it reads");

  caller = new AbortController(), d = document();
  reader = await start(d, caller.signal);
  await turn();
  d.waiting.shift()(new Uint8Array(3)); // the queue is full: no pull will come
  await turn();
  caller.abort(reason);
  assert.deepEqual(d.calls, ["open", "read", "release", "close"], "while nobody reads");
  await assert.rejects(reader.read(), reason);

  caller = new AbortController(), d = document();
  caller.signal.addEventListener("abort", event => event.stopImmediatePropagation());
  reader = await start(d, caller.signal);
  const first = reader.read();
  await turn();
  d.waiting.shift()(new Uint8Array([1]));
  assert.deepEqual((await first).value, new Uint8Array([1]));
  await turn();
  caller.abort(reason);
  d.waiting.shift()(new Uint8Array([2]));
  await assert.rejects(reader.read(), reason);
  assert.deepEqual(d.calls, ["open", "read", "read", "release", "close"]);
});

test("a content file shares its descriptor until close and a pipe has no file", async () => {
  // Inspect exactly the source passed across the lith:fs boundary.
  const { ContentUriSource } = await importWithStubs(new URL("../src/document.ts", import.meta.url), {
    "lith:fs": "export const fileFrom = source => source;",
  }, {});
  for (const size of [4294967300n, -1n]) {
    const calls = [];
    const source = new ContentUriSource(() => {
      calls.push("at");
      return {
        stat(done) {
          const view = new DataView(new ArrayBuffer(16));
          view.setBigInt64(0, size);
          view.setBigInt64(8, 1700000000123n);
          done(new Uint8Array(view.buffer));
        },
        readAt(offset, length, done) {
          calls.push([offset, length]);
          if (offset === 0n) done(undefined, "PERMISSION_DENIED", "revoked");
          else done(new Uint8Array([65, 66]));
        },
        release() { calls.push("release"); }, async close() { calls.push("close"); },
      };
    }, { async close() {} }, "a.txt", "text/plain", null);
    const file = await source.asFile();
    if (size < 0) assert.equal(file, null);
    else {
      assert.deepEqual([file.name, file.type, file.size, file.lastModified], ["a.txt", "text/plain", Number(size), 1700000000123]);
      assert.deepEqual(await file.read(4294967297, 2), new Uint8Array([65, 66]));
      await assert.rejects((await source.asFile()).read(0, 1), { code: "PERMISSION_DENIED" });
      assert.deepEqual(calls.splice(1), [[4294967297n, 2], [0n, 1]]);
    }
    await source.close();
    await source.close();
    await assert.rejects(source.asFile(), /closed/);
    if (file) await assert.rejects(file.read(2, 1), /closed/);
    assert.deepEqual(calls, ["at", "release", "close"]);
  }
});

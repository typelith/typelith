// @lapisui/camera on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import "../../host-node/src/ts-loader.mjs";
import "../../bindgen-android/test-support/jni-shim.mjs";

async function importWithStubs(url, stubs, state) {
  const id = crypto.randomUUID(), fresh = new URL(url);
  fresh.search = "?stub=" + id;
  (globalThis.__lithStubState ??= {})[id] = state;
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL !== fresh.href || !Object.hasOwn(stubs, specifier)) return next(specifier, context);
    return { url: "data:text/javascript," + encodeURIComponent(`const state = globalThis.__lithStubState["${id}"];\n${stubs[specifier]}`), shortCircuit: true };
  } });
  try { return await import(fresh.href); } finally { hook.deregister(); }
}

test("a scan feed that has nothing outstanding stops no other feed's scan", async () => {
  const state = { stopped: 0, scanning: [] };
  const { scan } = await importWithStubs(new URL("../src/host/scanner/android.ts", import.meta.url), {
    "lith:native:barcode": `export const installScanner = () => true;`,
    "../../gen/android-scanner.gen.js": `
      export const LapisScanner_Callback = { implement: m => ({ methods: m, ref() { return this; }, close() {} }) };
      export const LapisScanner = {
        start() { return { stop: () => state.stopped++, close() {} }; },
      };
    `,
    "../android.js": `
      let scanning = false;
      const handle = { pump: {}, isClosed: () => false, isScanning: () => scanning, setScanning(a) { scanning = a; state.scanning.push(a); } };
      export const scannerHandle = () => handle;
      export const toError = (c, m) => Object.assign(new Error(m), { code: c });
    `,
  }, state);
  const idle = scan({});
  await idle.close();
  assert.equal(state.stopped, 0);
  const busy = scan({});
  void busy[Symbol.asyncIterator]().next();
  await busy.close();
  assert.equal(state.stopped, 1);
  assert.deepEqual(state.scanning, [true, false]);

  // Invalid format throws at first read, not when scan() is called
  const bad = scan({}, { formats: ["ean_13"] });
  await assert.rejects(bad[Symbol.asyncIterator]().next(), { code: "UNSUPPORTED_OPTION" });

  // Aborting signal stops an in-flight scan and ends the feed
  const ac = new AbortController();
  const aborted = scan({}, { signal: ac.signal });
  const pending = aborted[Symbol.asyncIterator]().next();
  ac.abort();
  assert.deepEqual(await pending, { done: true, value: undefined });
  assert.equal(state.stopped, 2);
});

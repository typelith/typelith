// @lapisui/camera on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("a scan feed that has nothing outstanding stops no other feed's scan", async () => {
  const state = { stopped: 0 };
  const { scan } = await importWithStubs(new URL("../src/host/scanner/android.ts", import.meta.url), {
    "@typelith/bindgen-android": `export const createAndroidBinding = () => () => {};`,
    "lith:native:barcode": `export const installScanner = () => true;`,
    "../../gen/android-scanner.gen.js": `export const installTransport = () => {}, LapisScanner = { scan() {}, stop: () => state.stopped++ };`,
    "../../gen/android-scanner.jni.gen.js": `export const JNI_TABLE = "";`,
    "../android.js": `export const sessionId = () => 1, toError = () => {};`,
  }, state);
  const idle = await scan({});
  await idle.close();
  assert.equal(state.stopped, 0);
  const busy = await scan({});
  void busy[Symbol.asyncIterator]().next();
  await busy.close();
  assert.equal(state.stopped, 1);
});

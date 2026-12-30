import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("on Android a recording format it does not write is refused before the microphone is asked for", async () => {
  const state = { started: [], asked: 0 };
  const { record } = await importWithStubs(new URL("../src/host/record/android.ts", import.meta.url), {
    "@typelith/bindgen-android": `export const androidApplication = () => () => ({ checkSelfPermission: () => { state.asked++; return 0; } }), createAndroidBinding = () => ({});`,
    "../../gen/android-record.jni.gen.js": `export const JNI_TABLE = {};`,
    "../../gen/android-record.gen.js": `
      export class Context {} export const LapisContext = { application: () => ({}) }, LapisHost = {}, installTransport = () => {};
      export const LapisAudio = { startRecording: (app, mime) => { if (state.broken) throw new Error("start failed"); return state.started.push(mime); } };`,
  }, state);
  for (const mimeType of ["audio/webm", "audio/ogg; codecs=vorbis", 'audio/mp4; CODECS = "opus"', "audio/3gpp; codecs=mp4a.40.2"]) {
    await assert.rejects(record({ mimeType }), { code: "UNSUPPORTED_OPTION" });
  }
  assert.deepEqual(state, { started: [], asked: 0 });
  for (const mimeType of [undefined, "audio/ogg; codecs=opus", "Audio/MP4", 'audio/mp4; codecs="mp4a.40.2"', "audio/3gpp; codecs=samr"]) await record({ mimeType });
  assert.deepEqual(state.started, [undefined, "audio/ogg", "audio/mp4", "audio/mp4", "audio/3gpp"]);
  state.broken = true;
  await assert.rejects(record(), { code: "HARDWARE_UNAVAILABLE" });
});

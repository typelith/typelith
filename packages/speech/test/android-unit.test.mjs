// @lapisui/speech on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

test("recognize feed drains queued transcripts, throws error once, then returns done", async () => {
  const { host } = await androidHost(new URL("../src/host/recognize/android.ts?test=r2-feed", import.meta.url), `
    export const recognizeApplicationContext = () => ({ checkSelfPermission: () => 0 });
    export const LapisHost = {};
    export const LapisSpeech = {
      isRecognitionAvailable: () => true,
      isOnDeviceRecognitionAvailable: () => true,
      startRecognition(_app, _lang, _onDevice, cb) {
        cb(0, "hello", undefined, undefined);
        cb(3, undefined, "HARDWARE_UNAVAILABLE", "mic lost");
        return 1;
      },
      stopRecognition() {},
    };
  `);
  const feed = await host.recognize({ language: "en-US", onDeviceOnly: true });
  const it = feed[Symbol.asyncIterator]();
  assert.deepEqual(await it.next(), { done: false, value: { text: "hello", final: false } });
  await assert.rejects(it.next(), { code: "HARDWARE_UNAVAILABLE" });
  assert.deepEqual(await it.next(), { done: true, value: undefined });
  await feed.close();
});

test("speech recognize and speak keep their package-specific error allowlists", async () => {
  const { host: rec } = await androidHost(new URL("../src/host/recognize/android.ts?test=r2-allow", import.meta.url), `
    export const recognizeApplicationContext = () => ({ checkSelfPermission: () => 0 });
    export const LapisHost = {};
    export const LapisSpeech = {
      isRecognitionAvailable: () => true,
      isOnDeviceRecognitionAvailable: () => true,
      startRecognition(_app, _lang, _onDevice, cb) {
        cb(3, undefined, "CORRUPT", "unexpected code");
        return 1;
      },
      stopRecognition() {},
    };
  `);
  const feed = await rec.recognize({ language: "en-US", onDeviceOnly: true });
  await assert.rejects(feed[Symbol.asyncIterator]().next(), e => e.code === "INTERNAL" && e.message === "unexpected code");
  await feed.close();

  const { host: tts } = await androidHost(new URL("../src/host/android.ts?test=r2-allow", import.meta.url), `
    export const applicationContext = () => ({});
    export const LapisSpeech = {
      speak(_app, _text, _voice, _lang, cb) {
        cb("PERMISSION_DENIED:not in speech allowlist");
        return 1;
      },
      stop() {},
    };
  `);
  const utt = await tts.speak("hi");
  await assert.rejects(utt.finished, e => e.code === "INTERNAL" && e.message === "not in speech allowlist");
});

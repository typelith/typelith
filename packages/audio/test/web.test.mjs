import { test } from "node:test";
import assert from "node:assert/strict";
import { open } from "../src/host/web.ts";
import { permission, record, openPcmStream } from "../src/host/record/web.ts";

test("playback needs no media capture and releases only its own lock screen metadata", async () => {
  globalThis.Audio = class extends EventTarget {
    play() {}
    pause() {}
    removeAttribute() {}
    load() {}
  };
  navigator.mediaSession = {};
  globalThis.MediaMetadata = class { constructor({ title }) { this.title = title; } };
  const a = await open("a");
  const b = await open("b");
  await a.play();
  await a.setNowPlaying({ title: "one" });
  await b.setNowPlaying({ title: "two" });
  await a.close();
  assert.equal(navigator.mediaSession.metadata.title, "two");
  await assert.rejects(a.play(), { code: "HARDWARE_UNAVAILABLE" });
  await b[Symbol.asyncDispose]();
  assert.equal(navigator.mediaSession.metadata, null);
});

test("stop drains final recorder data and releases the microphone once", async () => {
  let stops = 0;
  navigator.mediaDevices = { async getUserMedia(options) {
    assert.deepEqual(options, { audio: true });
    return { getTracks: () => [{ stop() { stops++; } }] };
  } };
  globalThis.MediaRecorder = class {
    start() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      queueMicrotask(() => {
        this.ondataavailable({ data: new Blob(["sound"], { type: "audio/webm" }) });
        this.onstop();
      });
    }
  };
  const recorder = await record();
  const source = await recorder.stop();
  await recorder.close();
  assert.equal(source.mimeType, "audio/webm");
  assert.equal(await new Response(await source.openStream()).text(), "sound");
  assert.equal(stops, 1);
  await assert.rejects(openPcmStream(), { code: "NOT_IMPLEMENTED" });
});

test("disposal without saving drains and discards the recording once", async () => {
  let stops = 0;
  navigator.mediaDevices = { async getUserMedia() {
    return { getTracks: () => [{ stop() { stops++; } }] };
  } };
  globalThis.MediaRecorder = class {
    start() { this.state = "recording"; }
    stop() { queueMicrotask(() => this.onstop()); }
  };
  const recorder = await record();
  await Promise.all([recorder.close(), recorder[Symbol.asyncDispose]()]);
  assert.equal(stops, 1);
  await assert.rejects(recorder.stop(), { code: "HARDWARE_UNAVAILABLE" });
});

test("audio/record web permission.request() returns granted or denied", async () => {
  let stops = 0;
  navigator.mediaDevices = { async getUserMedia() { return { getTracks: () => [{ stop() { stops++; } }] }; } };
  assert.equal(await permission.request(), "granted");
  assert.equal(stops, 1);
  navigator.mediaDevices = { async getUserMedia() { throw Object.assign(new Error("denied"), { name: "NotAllowedError" }); } };
  assert.equal(await permission.request(), "denied");
});

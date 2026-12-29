import { test } from "node:test";
import assert from "node:assert/strict";
import { openVideoPlayer } from "../src/host/web.ts";

function setup() {
  const video = Object.assign(new EventTarget(), {
    async play() { this.playing = true; },
    pause() { this.playing = false; },
    removeAttribute(name) { delete this[name]; },
    load() { this.loaded = this.src; },
    remove() { this.removed = true; },
    async requestPictureInPicture() {
      document.pictureInPictureElement = this;
      this.dispatchEvent(new Event("enterpictureinpicture"));
    },
  });
  globalThis.document = {
    createElement(name) { assert.equal(name, "video"); return video; },
    pictureInPictureEnabled: true,
    async exitPictureInPicture() {
      this.pictureInPictureElement = null;
      video.dispatchEvent(new Event("leavepictureinpicture"));
    },
  };
  return video;
}

test("playback and PiP share one element, subscriptions and player release independently", async () => {
  const video = setup();
  const player = await openVideoPlayer("movie.mp4", { autoplay: true, muted: true });
  assert.equal(player.presentation().element, video);
  assert.equal(video.playing && video.muted, true);
  await player.seek(1500);
  assert.equal(video.currentTime, 1.5);
  await player.setRate(2);
  assert.equal(video.playbackRate, 2);
  const changes = [];
  const sub = player.onPresentationChange(p => changes.push(p.pictureInPicture));
  await player.enterPictureInPicture();
  await player.exitPictureInPicture();
  await sub.close();
  await player.enterPictureInPicture();
  await player[Symbol.asyncDispose]();
  assert.deepEqual(changes, [true, false]);
  assert.equal(document.pictureInPictureElement, null);
  assert.equal(video.playing, false);
  assert.equal(video.src, undefined);
  assert.equal(video.removed, true);
  await assert.rejects(player.play(), { code: "HARDWARE_UNAVAILABLE" });
});

test("connection reads the selected video URL", async () => {
  const video = setup();
  const player = await openVideoPlayer("https://media.example/movie");
  assert.deepEqual(player.connection(), { encrypted: true });
  video.currentSrc = "http://nas.local/movie";
  assert.deepEqual(player.connection(), { encrypted: false });
  video.currentSrc = "file:///movie.mp4";
  assert.equal(player.connection(), null);
  await player.close();
  assert.throws(() => player.connection(), { code: "HARDWARE_UNAVAILABLE" });
});

test("progress reports seconds, unknown duration and the last buffered end", async () => {
  const video = setup();
  const player = await openVideoPlayer({ url: "movie.mp4" });
  assert.equal(video.src, "movie.mp4");
  Object.assign(video, { currentTime: 0, duration: NaN, buffered: { length: 0 } });
  assert.deepEqual(await player.progress(), { position: 0, duration: null, buffered: 0 });
  await player.seek(1250);
  Object.assign(video, { duration: 7, buffered: { length: 2, end: i => [2, 6.5][i] } });
  assert.deepEqual(await player.progress(), { position: 1.25, duration: 7, buffered: 6.5 });
  await player.close();
  await assert.rejects(player.progress(), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(openVideoPlayer({ url: "movie.mp4", headers: { X: "key" } }), { code: "UNSUPPORTED_OPTION" });
});

test("denied autoplay releases the element and stream input is never buffered", async () => {
  const video = setup();
  video.play = async () => { throw new DOMException("", "NotAllowedError"); };
  await assert.rejects(openVideoPlayer("movie.mp4", { autoplay: true }), { code: "PERMISSION_DENIED" });
  assert.equal(video.removed, true);
  await assert.rejects(openVideoPlayer({ openStream: assert.fail }), { code: "UNSUPPORTED_OPTION" });
});

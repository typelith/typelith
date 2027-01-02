import { test } from "node:test";
import assert from "node:assert/strict";
import { open } from "../src/host/web.ts";
import { show } from "../src/host/preview/web.ts";

function setup() {
  const video = Object.assign(new EventTarget(), {
    style: { cssText: "" },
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

test("playback, preview show(), and PiP presentation feed share one element and release independently", async () => {
  const video = setup();
  const player = await open("movie.mp4", { autoplay: true, muted: true });
  const mounted = [];
  const view = show(player, { prepend: child => mounted.unshift(child) });
  assert.deepEqual(mounted, [video]);
  view[Symbol.dispose]();
  assert.equal(video.removed, true);
  video.removed = false;

  assert.equal(video.playing && video.muted, true);
  await player.seek(1.5);
  assert.equal(video.currentTime, 1.5);
  await assert.rejects(player.seek(-1), { code: "UNSUPPORTED_OPTION" });
  await player.setRate(2);
  assert.equal(video.playbackRate, 2);

  const ac = new AbortController();
  const pres = player.presentation({ signal: ac.signal })[Symbol.asyncIterator]();
  const first = (await pres.next()).value;
  assert.equal(first.element, video);
  assert.equal(first.pictureInPicture, false);
  await player.enterPictureInPicture();
  assert.equal((await pres.next()).value.pictureInPicture, true);
  await player.exitPictureInPicture();
  assert.equal((await pres.next()).value.pictureInPicture, false);
  ac.abort();
  assert.equal((await pres.next()).done, true);

  await player.enterPictureInPicture();
  await player[Symbol.asyncDispose]();
  assert.equal(document.pictureInPictureElement, null);
  assert.equal(video.playing, false);
  assert.equal(video.src, undefined);
  assert.equal(video.removed, true);
  await assert.rejects(player.play(), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(player.presentation()[Symbol.asyncIterator]().next(), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(player.status()[Symbol.asyncIterator]().next(), { code: "HARDWARE_UNAVAILABLE" });
});

test("connection reads the selected video URL", async () => {
  const video = setup();
  const player = await open("https://media.example/movie");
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
  const player = await open({ url: "movie.mp4" });
  assert.equal(video.src, "movie.mp4");
  Object.assign(video, { currentTime: 0, duration: NaN, buffered: { length: 0 } });
  assert.deepEqual(await player.progress(), { position: 0, duration: null, buffered: 0 });
  await player.seek(1.25);
  Object.assign(video, { duration: 7, buffered: { length: 2, end: i => [2, 6.5][i] } });
  assert.deepEqual(await player.progress(), { position: 1.25, duration: 7, buffered: 6.5 });
  await player.close();
  await assert.rejects(player.progress(), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(open({ url: "movie.mp4", headers: { X: "key" } }), { code: "UNSUPPORTED_OPTION" });
});

test("denied autoplay releases the element and stream input is never buffered", async () => {
  const video = setup();
  video.play = async () => { throw new DOMException("", "NotAllowedError"); };
  await assert.rejects(open("movie.mp4", { autoplay: true }), { code: "PERMISSION_DENIED" });
  assert.equal(video.removed, true);
  await assert.rejects(open({ openStream: assert.fail }), { code: "UNSUPPORTED_OPTION" });
});

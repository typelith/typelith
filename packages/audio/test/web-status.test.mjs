// The status of a player in a real browser, which plays a short tone. $CHROME names the browser; without one the tests say NOT RUN.
import { open } from "../src/host/web.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { inBrowser, skip } from "../../lapis-capability-types/test/support/browser.mjs";

const watched = `
  const seen = [];
  const read = (async () => { for await (const now of player.status()) seen.push(now.state); })();
  const currentStatus = async () => { await using f = player.status(); return (await f.next()).value; };
  const until = async state => { for (let i = 0; i < 400 && seen.at(-1) !== state; i++) await new Promise(r => setTimeout(r, 20)); if (seen.at(-1) !== state) throw new Error(state + " never came: " + seen); };`;

test("a play() that the browser refuses rejects and changes nothing", { skip, timeout: 60_000 }, async t => {
  assert.deepEqual(await inBrowser(t, ["--autoplay-policy=document-user-activation-required"], `
    const player = await openAudio(tone(1)); ${watched}
    const refused = await player.play().then(() => "played", e => e.code);
    await new Promise(r => setTimeout(r, 200));
    return { refused, seen, status: await currentStatus() };`),
  { refused: "PERMISSION_DENIED", seen: ["paused"], status: { state: "paused" } });
});

test("the statuses of a tone from its start to the end of the player", { skip, timeout: 60_000 }, async t => {
  assert.deepEqual(await inBrowser(t, ["--autoplay-policy=no-user-gesture-required"], `
    const player = await openAudio(tone(1)); ${watched}
    await player.play();
    await until("playing");
    await player.seek(0.3);
    await new Promise(r => elements[0].addEventListener("seeked", r, { once: true }));
    const afterSeek = [...seen];
    elements[0].pause(); // as the browser does for its media buttons
    await until("paused");
    await player.play();
    await until("ended");
    await player.seek(0.2);
    await until("paused");
    await player.play();
    await until("playing");
    elements[0].pause(); // and at once the application plays
    await player.play();
    const atOnce = [(await currentStatus()).state, elements[0].paused];
    await player.close();
    await read;
    const closed = [await player.status().next().catch(e => e.code)];
    return { afterSeek, seen: seen.slice(0, 7), atOnce, last: seen.at(-1), closed };`),
  { afterSeek: ["paused", "playing"], seen: ["paused", "playing", "paused", "playing", "ended", "paused", "playing"], atOnce: ["playing", false], last: "playing",
    closed: ["HARDWARE_UNAVAILABLE"] });
});

test("something that is no sound fails, and stays so", { skip, timeout: 60_000 }, async t => {
  const { status, played, details } = await inBrowser(t, ["--autoplay-policy=no-user-gesture-required"], `
    const player = await openAudio(URL.createObjectURL(new Blob(["text"], { type: "audio/wav" }))); ${watched}
    await until("failed");
    return { status: await currentStatus(), ...await player.play().then(() => ({ played: "played" }),
      e => ({ played: e.code, details: "unsupportedMedia" in e })) };`);
  assert.equal(status.state, "failed");
  assert.equal(status.code, "INTERNAL");
  assert.equal("unsupportedMedia" in status, false);
  assert.equal(details, false);
  assert.notEqual(played, "played");
});

test("a preloaded element takes over after a seek without an intermediate end", { skip, timeout: 60_000 }, async t => {
  const result = await inBrowser(t, ["--autoplay-policy=no-user-gesture-required"], `
    const player = await openAudio({ url: tone(2) }); ${watched}
    const tracks = player.tracks()[Symbol.asyncIterator]();
    const initial = (await tracks.next()).value;
    await player.setNext(tone(1));
    await player.play();
    await until("playing");
    await player.seek(1);
    const before = await player.progress();
    const track = (await tracks.next()).value;
    const after = await player.progress();
    await until("ended");
    await player.close();
    await read;
    return { initial, before, track, after, seen, released: elements.every(e => !e.hasAttribute("src")) };
  `);
  assert.deepEqual(result.seen, ["paused", "playing", "ended"]);
  assert.deepEqual([result.initial, result.before.track, result.track, result.after.track], [0, 0, 1, 1]);
  assert.ok(Math.abs(result.before.position - 1) < .25 && result.before.buffered > 1);
  assert.equal(result.before.duration, 2);
  assert.equal(result.after.duration, 1);
  assert.ok(result.released);
});

function audioElements() {
  const elements = [];
  globalThis.Audio = class extends EventTarget {
    paused = true;
    ended = false;
    currentTime = 0;
    duration = NaN;
    buffered = { length: 0 };
    constructor(src) { super(); this.src = src; elements.push(this); }
    send(event) { this.dispatchEvent(new Event(event)); }
    async play() { this.paused = this.ended = false; this.send("play"); }
    pause() { this.paused = true; this.send("pause"); }
    end() { this.ended = true; this.pause(); this.send("ended"); }
    removeAttribute(name) { delete this[name]; }
    load() { this.loads = (this.loads ?? 0) + 1; }
  };
  return elements;
}

async function currentStatus(player) {
  await using f = player.status();
  return (await f[Symbol.asyncIterator]().next()).value;
}

test("connection follows the selected URL and changes with the current track", async () => {
  const elements = audioElements(), player = await open("http://nas.local/a");
  assert.deepEqual(player.connection(), { encrypted: false });
  elements[0].currentSrc = "https://media.example/a";
  assert.deepEqual(player.connection(), { encrypted: true });
  await player.play();
  const ready = player.setNext("blob:https://example.org/b");
  elements[1].send("canplay");
  await ready;
  assert.deepEqual(player.connection(), { encrypted: true });
  elements[0].end();
  assert.equal(player.connection(), null);
  await player.close();
  assert.throws(() => player.connection(), { code: "HARDWARE_UNAVAILABLE" });
});

test("Web refuses headers before opening either element, without echoing them", async () => {
  const elements = audioElements();
  const player = await open("a");
  for (const request of [source => open(source), source => player.setNext(source)]) {
    for (const headers of [{ "": "secret" }, { "secret\r": "x" }, { x: "secret\n" }, { Authorization: "secret" }]) {
      await assert.rejects(request({ url: "b", headers }), e =>
        e.code === "UNSUPPORTED_OPTION" && !/secret|Authorization/.test(e.message) && (!headers.Authorization || /cookie/i.test(e.message)));
    }
  }
  assert.equal(elements.length, 1);
  assert.deepEqual(await player.progress(), { track: 0, position: 0, duration: null, buffered: 0 });
  await player.close();
});

test("late, replaced, failed and forgotten preparations never take over out of turn", async () => {
  const elements = audioElements(), player = await open("a");
  const states = player.status()[Symbol.asyncIterator](), tracks = player.tracks()[Symbol.asyncIterator]();
  assert.equal((await tracks.next()).value, 0);
  await player.play();
  assert.equal((await states.next()).value.state, "playing");
  const first = player.setNext("first");
  const second = player.setNext("b");
  await assert.rejects(first, { code: "USER_CANCELLED" });
  const [a, stale, b] = elements;
  stale.send("canplay");
  assert.equal(b.preload, "auto");
  assert.equal(stale.src, undefined);
  a.end();
  assert.deepEqual(await currentStatus(player), { state: "playing" });
  assert.equal((await player.progress()).track, 0);
  b.send("canplay");
  await second;
  assert.equal(b.paused, false);
  assert.equal(a.src, undefined);
  let pending = player.setNext("bad");
  elements.at(-1).send("error");
  await assert.rejects(pending, { code: "INTERNAL" });
  assert.equal(b.paused, false);
  pending = player.setNext("c");
  elements.at(-1).send("canplay");
  await pending;
  b.end();
  assert.equal((await tracks.next()).value, 2);
  const c = elements.at(-1);
  pending = player.setNext("removed");
  elements.at(-1).send("canplay");
  await pending;
  await player.setNext(null);
  assert.equal(elements.at(-1).src, undefined);
  c.end();
  assert.equal((await states.next()).value.state, "ended");
  await player.close();
  assert.ok((await tracks.next()).done && (await states.next()).done);
});

test("waiting honors a pause, cancellation and a late preparation error", async () => {
  for (const outcome of ["pause", "cancel", "fail"]) {
    const elements = audioElements(), player = await open("a");
    await player.play();
    const preparing = player.setNext("b");
    const [a, b] = elements;
    a.end();
    if (outcome === "pause") {
      await player.pause();
      b.send("canplay");
      await preparing;
      assert.equal(b.paused, true);
      assert.equal((await currentStatus(player)).state, "paused");
      await player.play();
      assert.equal(b.paused, false);
      assert.equal((await player.progress()).track, 1);
    } else {
      if (outcome === "cancel") await player.setNext(null);
      else b.send("error");
      await assert.rejects(preparing, { code: outcome === "cancel" ? "USER_CANCELLED" : "INTERNAL" });
      assert.equal((await currentStatus(player)).state, "ended");
      assert.equal((await player.progress()).track, 0);
    }
    await player.close();
  }
});

test("session owns artwork and offers both skip buttons exactly while subscribed", async () => {
  const elements = audioElements(), handlers = {};
  navigator.mediaSession = { setActionHandler(name, fn) { handlers[name] = fn; } };
  globalThis.MediaMetadata = class { constructor(init) { Object.assign(this, init); } };
  const player = await open("a");
  const bytes = new Uint8Array([1, 2, 3]);
  await player.setNowPlaying({ title: "a", artwork: bytes });
  const url = navigator.mediaSession.metadata.artwork[0].src;
  assert.match(url, /^blob:/);
  assert.equal(handlers.nexttrack, null);
  const one = player.commands()[Symbol.asyncIterator](), two = player.commands();
  handlers.nexttrack();
  handlers.previoustrack();
  await two.close();
  assert.equal((await one.next()).value, "next");
  assert.equal((await one.next()).value, "previous");
  await one.return();
  assert.deepEqual(handlers, { nexttrack: null, previoustrack: null });
  await player.play();
  const queued = player.setNext("b");
  elements[1].send("canplay");
  await queued;
  elements[0].end();
  assert.equal(navigator.mediaSession.metadata, null);
  const ac = new AbortController();
  const abortedReader = player.commands({ signal: ac.signal })[Symbol.asyncIterator]();
  ac.abort();
  assert.equal((await abortedReader.next()).done, true);
  assert.equal(handlers.nexttrack, null);
  const reader = player.commands()[Symbol.asyncIterator]();
  handlers.nexttrack();
  await player.close();
  assert.equal((await reader.next()).done, true);
  assert.equal(handlers.nexttrack, null);
  delete navigator.mediaSession;
});

test("closing before, during and after preparation settles feeds and frees both elements", async () => {
  for (const state of ["paused", "playing", "waiting", "ready", "failed"]) {
    const elements = audioElements(), player = await open("a");
    if (state !== "paused") await player.play();
    const pending = player.setNext("b");
    const [a, b] = elements;
    if (state === "waiting") a.end();
    if (state === "ready" || state === "failed") {
      b.send("canplay");
      await pending;
    }
    if (state === "failed") {
      b.send("error");
      a.end();
      assert.equal(b.loads, 1);
      b.send("error");
      assert.equal((await currentStatus(player)).state, "failed");
    }
    const commands = player.commands()[Symbol.asyncIterator]().next();
    await player.close();
    await player.close();
    if (state !== "ready" && state !== "failed") await assert.rejects(pending, { code: "HARDWARE_UNAVAILABLE" });
    b.send("canplay");
    assert.ok((await commands).done);
    assert.ok(elements.every(media => media.paused && media.src === undefined));
    const closed = { code: "HARDWARE_UNAVAILABLE" };
    for (const call of [player.play(), player.pause(), player.seek(0), player.progress(), player.setNext(null), player.setNowPlaying(null)])
      await assert.rejects(call, closed);
    for (const feed of [player.status(), player.tracks(), player.commands()])
      await assert.rejects(feed[Symbol.asyncIterator]().next(), closed);
  }
});

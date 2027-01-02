// The status, focus, MediaSession, track queue and HTTP media of a player on Android:
// MediaHttp on a plain JVM (needs a JDK) and the TypeScript host over realistic framework stubs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { registerHooks } from "node:module";
import "../../host-node/src/ts-loader.mjs";
import "../../bindgen-android/test-support/jni-shim.mjs";

async function importWithStubs(url, stubs, state) {
  const id = crypto.randomUUID(), fresh = new URL(url);
  fresh.search = "?stub=" + id;
  (globalThis.__lithStubState ??= {})[id] = state;
  const parts = new Set([fresh.href]);
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (!parts.has(context.parentURL) || !Object.hasOwn(stubs, specifier)) return next(specifier, context);
    if (stubs[specifier] === true) {
      const resolved = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL).href + fresh.search;
      parts.add(resolved);
      return { url: resolved, shortCircuit: true };
    }
    return { url: "data:text/javascript," + encodeURIComponent(`const state = globalThis.__lithStubState["${id}"];\n${stubs[specifier]}`), shortCircuit: true };
  } });
  try { return await import(fresh.href); } finally { hook.deregister(); }
}

const javac = process.env.JAVAC ?? "javac";
const skip = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

function runJava(t, main) {
  const out = mkdtempSync(join(tmpdir(), "lith-audio-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const stubs = join(import.meta.dirname, "android/java");
  const built = spawnSync(javac, ["-d", out, "-sourcepath", stubs, join(stubs, `lith/lapis/${main}.java`),
    resolve(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis/MediaHttp.java")], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", out, `lith.lapis.${main}`], { cwd: out, encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout.trim().split("\n");
}

test("HTTP media checks the whole DNS answer, names and every redirect", { skip }, t => {
  assert.deepEqual(runJava(t, "MediaHttpMain"), ["checked"]);
});

/** Builds an in-memory Android framework (MediaPlayer, AudioManager, MediaSession, MediaHttp, BitmapFactory) for host unit tests. */
async function createAudioEnv(overrides = {}) {
  const state = {
    cleartextPolicy: null,
    audio: { refuse: false, held: null, hooks: new Map(), nextToken: 1 },
    session: { token: 0, callback: null, state: null, metadata: null, active: false },
    players: [],
    livePlayers: 0,
    lastPlayer: null,
    deferPrepare: false,
    httpBehavior: null,
    ...overrides,
  };
  const stubs = {
    "./android-session.js": true,
    "@typelith/bindgen-android/context": `
      export const application = () => ({});
    `,
    "../gen/android.gen.js": `
      const disp = (o = {}) => ({ ...o, ref() { return this; }, unref() { return this; }, close() {}, [Symbol.dispose]() {} });
      export class Context {
        constructor() {}
        getPackageManager() {
          return disp({
            getApplicationInfo: () => disp({ metaData: state.cleartextPolicy === null ? null : disp({ getString: k => k === "android.cleartextMedia" ? state.cleartextPolicy : null }) }),
          });
        }
        getPackageName() { return "dev.typelith.test"; }
      }
      export class PackageManager { static GET_META_DATA = 128; }
      export class PackageItemInfo { constructor(info) { this.metaData = info.metaData; } }
      export const AudioAttributes = { USAGE_MEDIA: 1, CONTENT_TYPE_MUSIC: 2 };
      export const AudioAttributes_Builder = { create: () => disp({ setUsage() { return null; }, setContentType() { return null; }, build: () => disp() }) };
      export const LapisAudioSession_PauseHook = { implement: methods => disp({ methods }) };
      export const LapisAudioSession_SessionCallback = { implement: methods => disp({ methods }) };
      export const LapisAudioSession = {
        acquireFocus(_ctx, existingToken, hook) {
          if (state.audio.refuse) return 0;
          state.audio.held = { tag: "focus" };
          const token = existingToken || state.audio.nextToken++;
          state.audio.hooks.set(token, hook);
          return token;
        },
        releaseFocus(_ctx, token) {
          state.audio.hooks.delete(token);
          if (state.audio.hooks.size === 0) state.audio.held = null;
        },
        claimSession(_ctx, existingToken, cb, metadata, playbackState) {
          if (state.session.token !== existingToken || existingToken === 0) {
            state.session.token = state.audio.nextToken++;
            state.session.callback = cb;
          }
          state.session.metadata = metadata;
          state.session.state = playbackState;
          state.session.active = true;
          return state.session.token;
        },
        updateSession(token, playbackState) {
          if (state.session.token === token) state.session.state = playbackState;
        },
        clearSessionMetadata(token) {
          if (state.session.token === token) state.session.metadata = null;
        },
        clearSession(token) {
          if (state.session.token === token) {
            state.session.metadata = null;
            state.session.active = false;
            state.session.token = 0;
          }
        },
      };
      export const BitmapFactory_Options = { create: () => disp({ inJustDecodeBounds: false, inSampleSize: 1, outWidth: 0, outHeight: 0 }) };
      export const BitmapFactory = {
        decodeByteArray(bytes, _off, _len, opts) {
          if (opts.inJustDecodeBounds) { opts.outWidth = 2048; opts.outHeight = 1024; return null; }
          if (bytes.length === 0) return null;
          return disp({ width: Math.trunc(2048 / opts.inSampleSize), height: Math.trunc(1024 / opts.inSampleSize) });
        },
      };
      export const MediaMetadata = {
        METADATA_KEY_TITLE: "title", METADATA_KEY_ARTIST: "artist", METADATA_KEY_ALBUM: "album", METADATA_KEY_ALBUM_ART: "art",
      };
      export const MediaMetadata_Builder = {
        create() {
          const m = {};
          return disp({
            putString(k, v) { m[k] = v; return null; },
            putBitmap(k, v) { m[k] = v; return null; },
            build: () => disp(m),
          });
        },
      };
      export const PlaybackState = {
        STATE_PLAYING: 3, STATE_PAUSED: 2, STATE_ERROR: 7, PLAYBACK_POSITION_UNKNOWN: -1n,
        ACTION_PLAY: 4n, ACTION_PAUSE: 2n, ACTION_SEEK_TO: 256n, ACTION_SKIP_TO_NEXT: 32n, ACTION_SKIP_TO_PREVIOUS: 16n,
      };
      export const PlaybackState_Builder = {
        create() {
          const s = { actions: 0n, state: 0, position: 0n, speed: 0 };
          return disp({
            setActions(a) { s.actions = BigInt(a); return null; },
            setState(st, pos, sp) { s.state = st; s.position = BigInt(pos); s.speed = sp; return null; },
            build: () => disp(s),
          });
        },
      };
      export const Uri = {
        parse(raw) {
          const m = new RegExp("^([a-zA-Z][a-zA-Z0-9+.-]*):(//[^/?#]*)?([^?#]*)").exec(raw);
          return disp({ raw, getScheme: () => m ? m[1] : null, getPath: () => m ? m[3] : raw });
        },
      };
      export const HashMap = {
        create() {
          const entries = new Map();
          return disp({ entries, put(k, v) { entries.set(k, v); return null; } });
        },
      };
      export const Runnable = { implement: methods => disp({ methods }) };
      export const MediaHttp = {
        REFUSED: "Cannot play unencrypted http:// media. Check android.cleartextMedia in lapis.app.json",
        create(url, policy, headers) {
          const cfg = state.httpBehavior?.(url, policy, headers?.entries ?? null) ?? {};
          const inst = disp({
            url, policy, headers: headers?.entries ? new Map(headers.entries) : null,
            finalUrl: cfg.finalUrl ?? url,
            isLive: cfg.live ?? false,
            isEncrypted: cfg.encrypted ?? (cfg.finalUrl ?? url).startsWith("https:"),
            failCode: cfg.failCode ?? null,
            failMsg: cfg.failMsg ?? null,
            onFailure: null,
            async connect() {
              if (cfg.connectError) throw cfg.connectError;
            },
            address() { return this.finalUrl; },
            encrypted() { return this.isEncrypted; },
            live() { return this.isLive; },
            failureCode() { return this.failCode; },
            failureMessage() { return this.failMsg; },
            setOnFailure(cb) { this.onFailure = cb; },
            triggerFailure(code, msg) { this.failCode = code; this.failMsg = msg; this.onFailure?.methods.run(); },
            close_() { this.closedSource = true; },
          });
          state.lastHttp = inst;
          return inst;
        },
      };
      export const MediaPlayer_OnBufferingUpdateListener = { implement: methods => disp({ methods }) };
      export const MediaPlayer_OnCompletionListener = { implement: methods => disp({ methods }) };
      export const MediaPlayer_OnPreparedListener = { implement: methods => disp({ methods }) };
      export const MediaPlayer = {
        create() {
          state.livePlayers++;
          const mp = {
            playing: false, released: false, broken: false, position: 0, duration: 8000,
            next: null, source: null, address: null, headers: null,
            onPrepared: null, onCompletion: null, onError: null, onBuffering: null,
            setAudioAttributes() {},
            async setDataSource(path) { this.address = path; },
            setDataSourceMediaDataSource(src) { this.source = src; },
            async setDataSourceContextUriMap(_ctx, uri, headers) { this.address = uri.raw; this.headers = headers?.entries ? new Map(headers.entries) : null; },
            setOnPreparedListener(l) { this.onPrepared = l; },
            setOnCompletionListener(l) { this.onCompletion = l; },
            setOnErrorListener(l) { this.onError = l; },
            setOnBufferingUpdateListener(l) { this.onBuffering = l; },
            prepareAsync() {
              if (!state.deferPrepare) queueMicrotask(() => { if (!this.released) this.ready(); });
            },
            ready() { this.onPrepared?.methods.onPrepared(null); },
            start() {
              if (this.broken) throw new Error("java.lang.IllegalStateException: start");
              this.playing = true;
            },
            pause() { this.playing = false; },
            isPlaying() { return this.playing; },
            seekTo(ms) { this.position = ms; },
            getCurrentPosition() { return this.position; },
            getDuration() { return this.duration; },
            setNextMediaPlayer(n) { this.next = n; },
            release() { if (!this.released) { this.released = true; this.playing = false; state.livePlayers--; } },
            end() { this.playing = false; if (this.next) this.next.playing = true; this.onCompletion?.methods.onCompletion(null); },
            lateEnd() { this.onCompletion?.methods.onCompletion(null); },
            handoff() { this.playing = false; if (this.next) this.next.playing = true; },
            fail(what = 100, extra = 0) { this.playing = false; this.onError?.methods.onError.call(null, what, extra); },
            close() {},
            [Symbol.dispose]() {},
          };
          state.lastPlayer = mp;
          state.players.push(mp);
          return mp;
        },
      };
    `,
  };
  const host = await importWithStubs(new URL("../src/host/android.ts", import.meta.url), stubs, state);
  return { host, state };
}

async function currentStatus(player) {
  await using feed = player.status();
  return (await feed.next()).value;
}

test("a player that has played to the end no longer shows as playing and gives the audio focus back", async () => {
  const { host, state } = await createAudioEnv();
  const player = await host.open("a");
  await player.setNowPlaying({ title: "title" });
  await player.play();
  assert.equal(state.session.state.state, 3);
  assert.ok(state.audio.held !== null);
  state.lastPlayer.end();
  assert.equal(state.session.state.state, 2);
  assert.equal(state.audio.held, null);
  await player.play();
  assert.equal(state.session.state.state, 3);
  assert.ok(state.audio.held !== null);
  await player.close();
});

test("a watch is told what the application, the system and the player itself do, and the last status is what the player does", async () => {
  const { host, state } = await createAudioEnv();
  const player = await host.open("a");
  await player.setNowPlaying({ title: "title" });
  const it = player.status()[Symbol.asyncIterator]();
  const nextStatus = async () => (await it.next()).value;

  assert.deepEqual(await nextStatus(), { state: "paused" });

  state.audio.refuse = true;
  await assert.rejects(player.play(), { code: "SYSTEM_POLICY" });
  assert.deepEqual(await currentStatus(player), { state: "paused" });

  state.audio.refuse = false;
  await player.play();
  await player.seek(0.5);
  assert.deepEqual(await nextStatus(), { state: "playing" });

  // System pause & play via LapisAudioSession.SessionCallback
  state.session.callback.methods.onPause();
  assert.deepEqual(await nextStatus(), { state: "paused" });
  state.session.callback.methods.onPlay();
  assert.deepEqual(await nextStatus(), { state: "playing" });

  // Audio focus lost -> all active hooks pause
  state.audio.held = null;
  for (const h of [...state.audio.hooks.values()]) h.methods.onPause();
  assert.deepEqual(await nextStatus(), { state: "paused" });

  // Play then becoming-noisy broadcast (unplugged headphones) -> all active hooks pause
  await player.play();
  assert.deepEqual(await nextStatus(), { state: "playing" });
  for (const h of [...state.audio.hooks.values()]) h.methods.onPause();
  assert.deepEqual(await nextStatus(), { state: "paused" });

  // Play, end, pause, seek after end
  await player.play();
  assert.deepEqual(await nextStatus(), { state: "playing" });
  state.lastPlayer.end();
  await player.pause();
  assert.deepEqual(await nextStatus(), { state: "ended" });
  await player.seek(0);
  assert.deepEqual(await nextStatus(), { state: "paused" });

  // Late end while playing or paused is ignored
  await player.play();
  assert.deepEqual(await nextStatus(), { state: "playing" });
  state.lastPlayer.lateEnd();
  assert.deepEqual(await currentStatus(player), { state: "playing" });
  await player.pause();
  assert.deepEqual(await nextStatus(), { state: "paused" });
  state.lastPlayer.lateEnd();
  assert.deepEqual(await currentStatus(player), { state: "paused" });
  assert.ok(state.audio.held !== null);

  // Start failure releases focus and keeps paused
  state.lastPlayer.broken = true;
  await assert.rejects(player.play(), { code: "INTERNAL" });
  assert.deepEqual(await currentStatus(player), { state: "paused" });
  assert.equal(state.audio.held, null);

  // Decoder error moves to failed and stays failed
  state.lastPlayer.broken = false;
  await player.play();
  state.lastPlayer.fail(100, 0);
  assert.deepEqual(await currentStatus(player), { state: "failed", code: "INTERNAL", message: "MediaPlayer error what=100 extra=0" });
  await assert.rejects(player.play(), { code: "INTERNAL", message: "MediaPlayer error what=100 extra=0" });
  assert.deepEqual(await nextStatus(), { state: "failed", code: "INTERNAL", message: "MediaPlayer error what=100 extra=0" });

  await player.close();
  assert.equal((await it.next()).done, true);
  await assert.rejects(player.status()[Symbol.asyncIterator]().next(), { code: "HARDWARE_UNAVAILABLE" });
  assert.equal(state.audio.held, null);
  assert.equal(state.livePlayers, 0);
});

test("two framework players, requests, session actions, preparation races and release", async () => {
  const url = "https://example.invalid/secure";
  const headers = { Authorization: "Bearer example", "X-Empty": "" };
  const { host, state } = await createAudioEnv({
    httpBehavior(u, _p, h) {
      if (u.endsWith("/broken")) return { failCode: "INTERNAL", failMsg: "broken" };
      if (u.endsWith("/secure") && !h?.has("Authorization")) return { failCode: "INTERNAL", failMsg: "401" };
      return {};
    },
  });

  await assert.rejects(host.open(url), { code: "INTERNAL" });
  const player = await host.open({ url, headers });
  const a = state.lastPlayer;
  assert.equal(a.headers.get("android-allow-cross-domain-redirect"), "0");
  assert.equal(a.headers.get("Authorization"), "Bearer example");
  assert.equal(a.headers.get("X-Empty"), "");
  assert.equal(Object.keys(headers).length, 2, "caller headers not mutated");

  await player.play();
  await player.setNowPlaying({ title: "a", artwork: new Uint8Array([1]) });
  assert.equal(state.session.metadata.art.width, 512, "artwork downscaled to 512");
  const skips = 16n | 32n;
  assert.equal(state.session.state.actions & skips, 0n, "no command reader");

  const cmdFeed = player.commands();
  const cmds = cmdFeed[Symbol.asyncIterator]();
  assert.equal(state.session.state.actions & skips, skips, "command reader active");
  state.session.callback.methods.onSkipToNext();
  state.session.callback.methods.onSkipToPrevious();
  assert.equal((await cmds.next()).value, "next");
  assert.equal((await cmds.next()).value, "previous");
  await cmdFeed.close();
  assert.equal(state.session.state.actions & skips, 0n, "command reader left");

  const tracks = player.tracks()[Symbol.asyncIterator]();
  assert.equal((await tracks.next()).value, 0);

  // Linked replacement & snapshot & handoff
  await player.setNext({ url, headers });
  const old = state.lastPlayer;
  await player.setNext({ url, headers });
  const b = state.lastPlayer;
  assert.equal(old.released, true);
  assert.equal(a.next, b);
  a.onBuffering.methods.onBufferingUpdate(null, 75);
  await player.seek(1.5);
  assert.deepEqual(await player.progress(), { position: 1.5, duration: 8, buffered: 6, track: 0 });
  assert.deepEqual(player.connection(), { encrypted: true });

  a.end();
  a.fail();
  assert.equal(a.released, true);
  assert.equal(b.playing, true);
  assert.equal(state.session.metadata, null, "session metadata cleared on track change");
  assert.equal((await tracks.next()).value, 1);

  // Stale preparation cancelled with USER_CANCELLED, late handoff with no intermediate end
  state.deferPrepare = true;
  const staleP = player.setNext({ url, headers });
  await Promise.resolve();
  const stale = state.lastPlayer;
  const cP = player.setNext({ url, headers });
  await assert.rejects(staleP, { code: "USER_CANCELLED" });
  const c = state.lastPlayer;
  stale.ready();
  assert.equal(stale.released, true);
  b.end();
  assert.deepEqual(await currentStatus(player), { state: "playing" }, "no intermediate end while waiting for next");
  c.ready();
  await cP;
  assert.equal(c.playing, true);
  assert.equal(b.released, true);
  assert.equal((await tracks.next()).value, 2);

  // Focus follows promoted current track
  state.audio.held = null;
  for (const h of [...state.audio.hooks.values()]) h.methods.onPause();
  assert.equal(c.playing, false);
  assert.deepEqual(await currentStatus(player), { state: "paused" });
  await player.play();
  c.end();
  assert.deepEqual(await currentStatus(player), { state: "ended" });
  await player.close();
  assert.equal(state.livePlayers, 0);
  assert.equal(state.audio.held, null);

  // Ready next fails -> retained and retried once at boundary; second failure fails player
  state.deferPrepare = false;
  const p2 = await host.open({ url, headers });
  const t1 = state.lastPlayer;
  await p2.play();
  await assert.rejects(p2.setNext("http://example.invalid/secure"), { code: "SYSTEM_POLICY" });
  await assert.rejects(p2.setNext({ url: "https://example.invalid/broken", headers }), { code: "INTERNAL" });
  assert.equal(t1.playing, true);
  await p2.setNext({ url, headers });
  const t2 = state.lastPlayer;
  t2.fail();
  assert.equal(t2.released, true);
  assert.equal(t1.next, null);
  assert.equal(t1.playing, true);
  t1.end(); // retries t2 automatically
  await new Promise(r => setTimeout(r, 10));
  assert.notEqual(state.lastPlayer, t2);
  assert.equal(state.lastPlayer.playing, true);
  assert.equal((await p2.progress()).track, 1);
  await p2.close();
  assert.equal(state.livePlayers, 0);

  // Handoff race: focus lost during framework handoff before completion arrives
  const p3 = await host.open({ url, headers });
  const h1 = state.lastPlayer;
  await p3.play();
  await p3.setNext({ url, headers });
  const h2 = state.lastPlayer;
  h1.handoff();
  state.audio.held = null;
  for (const h of [...state.audio.hooks.values()]) h.methods.onPause();
  h1.lateEnd();
  assert.equal(h2.playing, false);
  assert.deepEqual(await currentStatus(p3), { state: "paused" });
  assert.equal((await p3.progress()).track, 1);
  await p3.close();
  assert.equal(state.livePlayers, 0);
});

test("HTTP media player integration: protocol upgrade, live stream seek refusal, truncation, 429 and timeout", async () => {
  const { host, state } = await createAudioEnv({
    cleartextPolicy: "hosts:nas.local",
    httpBehavior(u) {
      if (u === "http://nas.local/a") return { finalUrl: "https://media.example/b", encrypted: true };
      if (u.endsWith("/short")) return { live: true, encrypted: true };
      if (u.endsWith("/busy")) return { failCode: "INTERNAL", failMsg: "media request failed (HTTP 429)" };
      if (u.endsWith("/stall")) return { live: true, encrypted: true };
      return {};
    },
  });

  // Final protocol reported after http -> https redirect
  const p1 = await host.open("http://nas.local/a");
  assert.deepEqual(p1.connection(), { encrypted: true });
  await p1.close();

  // Live stream refuses seek and fails on truncation
  const p2 = await host.open("https://media.example/short");
  assert.equal((await p2.progress()).duration, null);
  await assert.rejects(p2.seek(1), { code: "UNSUPPORTED_OPTION" });
  state.lastHttp.triggerFailure("INTERNAL", "incomplete media response");
  assert.equal((await currentStatus(p2)).state, "failed");
  await p2.close();

  // HTTP 429 fails open with status message
  await assert.rejects(host.open("https://media.example/busy"), e => e.code === "INTERNAL" && /429/.test(e.message));

  // Socket timeout on stream fails with TIMED_OUT
  const p3 = await host.open("https://media.example/stall");
  state.lastHttp.triggerFailure("TIMED_OUT", "media request timed out");
  assert.deepEqual(await currentStatus(p3), { state: "failed", code: "TIMED_OUT", message: "media request timed out" });
  await assert.rejects(p3.play(), { code: "TIMED_OUT" });
  await p3.close();
});

test("status() feed, signal abort, header validation, HDR error parsing, and close cleanup", async () => {
  const { host, state } = await createAudioEnv();
  for (const headers of [{ "": "secret" }, { "bad\r": "secret" }, { "bad\n": "secret" }, { name: "secret\n" }, { name: "secret\r" }]) {
    await assert.rejects(host.open({ url: "a", headers }), e => e.code === "UNSUPPORTED_OPTION" && !e.message.includes("secret"));
  }
  assert.equal(state.players.length, 0);

  const player = await host.open("a");
  await assert.rejects(player.setNext({ url: "b", headers: { "": "x" } }), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(player.setNext({ url: "a", headers: { Authorization: "x" } }), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(player.setNext({ url: "https://example.invalid/b", headers: { Host: "evil" } }), { code: "UNSUPPORTED_OPTION" });

  // HDR refusal structured parsing via parseError
  for (const transfer of ["pq", "hlg"]) {
    const message = `HDR (${transfer.toUpperCase()}) video is not supported`;
    const err = host.parseError(`UNSUPPORTED_OPTION\ttransfer\t\t\t\t${transfer}\t1920\t1080:${message}`);
    assert.equal(err.code, "UNSUPPORTED_OPTION");
    assert.equal(err.message, message);
    assert.deepEqual(err.unsupportedMedia, { reason: "transfer", transfer, width: 1920, height: 1080 });
  }

  // Signal abort ends a feed and releases its subscription
  const ac = new AbortController();
  const aborting = player.status({ signal: ac.signal })[Symbol.asyncIterator]();
  assert.deepEqual((await aborting.next()).value, { state: "paused" });
  const pendingAbort = aborting.next();
  ac.abort();
  assert.deepEqual(await pendingAbort, { done: true, value: undefined });

  const one = player.status()[Symbol.asyncIterator](), two = player.status()[Symbol.asyncIterator]();
  assert.deepEqual((await one.next()).value, { state: "paused" });
  await player.play();
  state.lastPlayer.fail(1, 0);
  assert.deepEqual((await one.next()).value, { state: "failed", code: "INTERNAL", message: "MediaPlayer error what=1 extra=0" });
  assert.deepEqual((await two.next()).value, { state: "failed", code: "INTERNAL", message: "MediaPlayer error what=1 extra=0" }, "only the last one is kept");
  await two.return();

  const waiting = one.next();
  await player.close();
  assert.deepEqual(await waiting, { done: true, value: undefined });
  assert.throws(() => player.connection(), { code: "HARDWARE_UNAVAILABLE" });
  // Feeds on a closed player return a feed immediately and fail on first read
  for (const feed of [player.status(), player.tracks(), player.commands()]) {
    await assert.rejects(feed[Symbol.asyncIterator]().next(), { code: "HARDWARE_UNAVAILABLE" });
  }
  await assert.rejects(player.setNext(null), { code: "HARDWARE_UNAVAILABLE" });
  await assert.rejects(player.progress(), { code: "HARDWARE_UNAVAILABLE" });
});

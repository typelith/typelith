// @lapisui/video on Android, what needs no device: API 29–35 surface/HDR/transfer selection,
// playback rate, Activity lifecycle, and error/refusal priority over stubbed Android classes.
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

async function createVideoEnv(initial = {}) {
  const state = {
    sdkInt: 35,
    resumed: true,
    finishing: false,
    trackMeta: null,
    lifecycleCb: null,
    lastSink: null,
    binds: [],
    rates: [],
    seeks: [],
    paused: 0,
    closed: 0,
    failures: [],
    unlinked: [],
    ...initial,
  };
  globalThis.__lithJniShim = {
    running: () => true,
  };
  const playbackUrl = new URL("../../audio/src/host/playback.ts", import.meta.url).href;
  const stubs = {
    "@lapisui/audio/android-runtime": `
      export { parseError } from ${JSON.stringify(playbackUrl)};
      export async function openPlayerWithOutput(source, output) {
        state.output = output;
        const mp = {
          width: 640, height: 360, speed: 1, pos: 100, hasVideoTrack: true,
          start() {},
          setVolume() {},
          getVideoWidth() { return this.width; },
          getVideoHeight() { return this.height; },
          getTrackInfo() { return this.hasVideoTrack ? [{ getTrackType: () => 1, close() {}, [Symbol.dispose]() {} }] : []; },
          getPlaybackParams() { return { setSpeed(r) { state.rates.push(r); return null; }, close() {}, [Symbol.dispose]() {} }; },
          setPlaybackParams() {},
          seekTo(ms) { state.seeks.push(ms); },
          getCurrentPosition() { return this.pos; },
          setOnVideoSizeChangedListener(l) { state.sizeCb = l; },
          setOnInfoListener(l) { state.infoCb = l; },
        };
        state.mp = mp;
        const url = typeof source === "string" ? source : source.url;
        const ctx = {
          isClosed: () => state.playerClosed === true,
          isCurrentMp: x => x === mp,
          status: () => state.playerStatus ?? "paused",
          hasError: () => state.playerError === true,
          isReady: () => state.playerReady !== false,
          connection: () => state.connection ?? 0,
          isLive: () => state.live === true,
          source: () => state.httpSource ?? null,
          currentMp: () => mp,
          failCurrent: (code, msg) => state.failures.push(code + ":" + msg),
          pause: () => { state.paused++; },
          close: () => { state.closed++; state.playerClosed = true; output.close(); },
        };
        if (ctx.connection() === 0 || ctx.isLive()) await output.probe(url, null, ctx.source());
        output.attach(ctx, mp, url, null);
        output.prepared(mp);
        return {
          play: async () => output.start(mp),
          pause: async () => {},
          seek: async s => output.seek(mp, s * 1000),
          status: () => ({ async *[Symbol.asyncIterator]() { yield { state: state.playerStatus ?? "paused" }; }, async close() {}, [Symbol.asyncDispose]() { return this.close(); } }),
          connection: () => null,
          progress: async () => ({ position: 0, duration: 4, buffered: 4 }),
          close: async () => { state.playerClosed = true; output.close(); },
          [Symbol.asyncDispose]() { return this.close(); },
        };
      }
    `,
    "@lapisui/camera/android-frames": `export const installFrames = () => true;`,
    "@typelith/bindgen-android/context": `
      export const application = () => ({ as: () => ({}) });
      export const activity = () => state.noActivity ? null : ({
        isFinishing: () => state.finishing,
        as: () => ({}),
        close() {},
        [Symbol.dispose]() {},
      });
      export const androidApp = () => ({});
      export const isLapisActivity = object => object?.isLapis !== false;
      export const lapisActivityResumed = () => state.resumed;
      export const temporaryFile = () => "/tmp/lith-video-1.tmp";
    `,
    "lith:fs": `
      export const readdirSync = () => ["video-of-the-program.tmp"];
      export const unlinkSync = path => { state.unlinked.push(path); };
      export const unlink = async () => {};
      export const writeStream = () => new WritableStream();
    `,
    "../gen/android.gen.js": `
      const disp = (o = {}) => ({ ...o, close() {}, [Symbol.dispose]() {} });
      export class Activity {
        constructor(raw) { this._raw = raw; }
        isFinishing() { return this._raw.isFinishing(); }
        close() {}
        [Symbol.dispose]() {}
      }
      export class Application {
        constructor() {}
        registerActivityLifecycleCallbacks(cb) { state.lifecycleCb = cb; }
        unregisterActivityLifecycleCallbacks() { state.lifecycleCb = null; }
      }
      export const Application_ActivityLifecycleCallbacks = { implement: methods => disp({ methods }) };
      export const HashMap = { create: () => disp({ put() { return null; } }) };
      export const ImageFormat = { YUV_420_888: 35 };
      export const MediaCodecInfo_CodecProfileLevel = {
        HEVCProfileMain: 1, HEVCProfileMain10: 2,
        AVCProfileBaseline: 1, AVCProfileConstrainedBaseline: 65536, AVCProfileMain: 2, AVCProfileHigh: 8, AVCProfileConstrainedHigh: 524288,
      };
      export const MediaFormat = {
        KEY_MIME: "mime", KEY_ROTATION: "rotation-degrees", KEY_COLOR_STANDARD: "color-standard",
        KEY_COLOR_RANGE: "color-range", KEY_WIDTH: "width", KEY_HEIGHT: "height",
        KEY_COLOR_TRANSFER: "color-transfer", KEY_PROFILE: "profile",
        COLOR_TRANSFER_ST2084: 6, COLOR_TRANSFER_HLG: 7,
        MIMETYPE_VIDEO_HEVC: "video/hevc", MIMETYPE_VIDEO_AVC: "video/avc",
      };
      export const Build_VERSION = { get SDK_INT() { return state.sdkInt; } };
      export const Uri = { parse: s => disp({ s }) };
      export class MediaHttp {
        constructor(raw) { this._raw = raw; }
        copy() { return disp(this._raw); }
        live() { return Boolean(this._raw?.live); }
        head() { return disp(); }
        failureCode() { return this._raw?.failCode ?? null; }
        failureMessage() { return this._raw?.failMsg ?? null; }
        close_() {}
        close() {}
        [Symbol.dispose]() {}
      }
      export const MediaExtractor = {
        create() {
          return disp({
            async setDataSource() {},
            async setDataSourceContextUriMap() {},
            getTrackCount() { return state.trackMeta ? 1 : 0; },
            getTrackFormat() {
              const t = state.trackMeta;
              return disp({
                getString: k => k === "mime" ? (t.mime ?? "video/hevc") : null,
                getInteger: (k, d) => t[k] ?? d,
              });
            },
            release() {},
          });
        },
      };
      export class MediaPlayer {
        static SEEK_CLOSEST = 3;
        constructor(raw) { this._raw = raw; }
        start() { this._raw.start(); }
        setVolume(l, r) { this._raw.setVolume(l, r); }
        getVideoWidth() { return this._raw.getVideoWidth(); }
        getVideoHeight() { return this._raw.getVideoHeight(); }
        getTrackInfo() { return this._raw.getTrackInfo(); }
        getPlaybackParams() { return this._raw.getPlaybackParams(); }
        setPlaybackParams(p) { this._raw.setPlaybackParams(p); }
        seekTo(ms) { this._raw.seekTo(ms); }
        getCurrentPosition() { return this._raw.getCurrentPosition(); }
        setOnVideoSizeChangedListener(l) { this._raw.setOnVideoSizeChangedListener(l); }
        setOnInfoListener(l) { this._raw.setOnInfoListener(l); }
      }
      export const MediaPlayer_TrackInfo = { MEDIA_TRACK_TYPE_VIDEO: 1 };
      export const MediaPlayer_OnVideoSizeChangedListener = { implement: methods => disp({ methods }) };
      export const LapisVideo_FailCallback = { implement: methods => disp({ methods }) };
      export const LapisVideo = {
        create(failCb) {
          const sink = disp({
            _slot: 1, _received: false, _shown: false, _transfer: 0, _w: 0, _h: 0, _failure: null,
            slot() { return this._slot; },
            receivedFrame() { return this._received; },
            shownFrame() { return this._shown; },
            transfer() { return this._transfer; },
            width() { return this._w; },
            height() { return this._h; },
            failure() { return this._failure; },
            bind(_mp, format, turns, standard, range, w, h, trc, probing) {
              const replaced = state.binds.length > 0 && state.binds.at(-1).format !== format;
              state.binds.push({ format, turns, standard, range, w, h, trc, probing });
              if (w) this._w = w;
              if (h) this._h = h;
              if (trc === 6 || this._transfer === 0) this._transfer = trc;
              return replaced;
            },
            finishProbe() {},
            reattach() {},
            fail(msg) { this._failure = msg; failCb.methods.onFailure(msg); },
            stop() {},
            close_() { this._slot = 0; },
          });
          state.lastSink = sink;
          return sink;
        },
      };
    `,
  };
  const host = await importWithStubs(new URL("../src/host/android.ts", import.meta.url), stubs, state);
  return { host, state };
}

test("API 29–35 surface format selection and HDR PQ/HLG refusals", async () => {
  for (let api = 29; api <= 35; api++) {
    // SDR -> YUV_420_888
    {
      const { host, state } = await createVideoEnv({ sdkInt: api, trackMeta: { width: 640, height: 360 } });
      const p = await host.open("/movie");
      assert.equal(state.binds.at(-1).format, 35, `API ${api} SDR`);
      await p.close();
    }
    // 10-bit HLG -> refused on API 29–30, YCBCR_P010 (54) on API 31+
    {
      const { host, state } = await createVideoEnv({
        sdkInt: api,
        trackMeta: { "color-transfer": 7, profile: 2, width: 640, height: 360 },
      });
      if (api < 31) {
        await assert.rejects(host.open("/movie"), /unsupported HDR transfer/);
        assert.deepEqual(state.output.refusal(), [
          "UNSUPPORTED_OPTION\ttransfer\t\t\t\thlg\t640\t360",
          "HDR (HLG) video is not supported",
        ]);
      } else {
        const p = await host.open("/movie");
        assert.equal(state.binds.at(-1).format, 54, `API ${api} 10-bit HLG uses P010`);
        await p.close();
      }
    }
    // PQ -> refused on all APIs
    {
      const { host, state } = await createVideoEnv({
        sdkInt: api,
        trackMeta: { "color-transfer": 6, profile: 2, width: 640, height: 360 },
      });
      await assert.rejects(host.open("/movie"), /unsupported HDR transfer/);
      assert.deepEqual(state.output.refusal(), [
        "UNSUPPORTED_OPTION\ttransfer\t\t\t\tpq\t640\t360",
        "HDR (PQ) video is not supported",
      ]);
    }
  }
});

test("playback speed, Activity lifecycle, info 805, pending network error, and refusal priority", async () => {
  const { host, state } = await createVideoEnv({
    sdkInt: 35,
    trackMeta: { "color-transfer": 7, profile: 1, width: 640, height: 360 },
  });
  const player = await host.open("/movie");
  const ac = new AbortController();
  const pres = player.presentation({ signal: ac.signal })[Symbol.asyncIterator]();
  assert.deepEqual((await pres.next()).value, { kind: "texture", slot: "ExternalTextureSlot", id: "1", generation: 1, width: 640, height: 360 });
  ac.abort();
  assert.deepEqual(await pres.next(), { done: true, value: undefined });

  // seek takes seconds (converted to ms for MediaPlayer)
  await player.seek(2.5);
  assert.deepEqual(state.seeks, [2500]);

  // Invalid rates rejected; paused setRate defers setPlaybackParams until play
  await assert.rejects(player.setRate(0), { code: "UNSUPPORTED_OPTION" });
  await assert.rejects(player.setRate(Number.NaN), { code: "UNSUPPORTED_OPTION" });
  await player.setRate(1.5);
  assert.deepEqual(state.rates, [], "paused player does not call setPlaybackParams immediately");
  await player.play();
  assert.deepEqual(state.rates, [1.5], "play applies pending rate");

  state.playerStatus = "playing";
  await player.setRate(2);
  assert.deepEqual(state.rates, [1.5, 2], "playing player applies rate immediately");

  // Activity pause pauses playback; foreground=false blocks start
  state.lifecycleCb.methods.onActivityPaused({ isLapis: true, close() {}, [Symbol.dispose]() {} });
  assert.equal(state.paused, 1);
  await assert.rejects(player.play(), /foreground activity/);
  state.lifecycleCb.methods.onActivityResumed({ isLapis: true, close() {}, [Symbol.dispose]() {} });

  // Info 805 fails with HLG refusal when no frame has been shown yet
  state.infoCb.methods.onInfo.call(null, 805, 0);
  assert.match(state.failures.at(-1), /^UNSUPPORTED_OPTION\ttransfer\t\t\t\thlg\t640\t360:HDR \(HLG\)/);

  // Once a frame was shown, HLG is no longer blamed for a late error
  state.lastSink._shown = true;
  assert.equal(state.output.refusal(), null);

  // Pending network timeout error takes precedence over generic failure
  state.httpSource = { failCode: "TIMED_OUT", failMsg: "media request timed out" };
  assert.equal(state.output.pendingError(), "TIMED_OUT:media request timed out");

  // Finishing Activity closes the player
  state.lifecycleCb.methods.onActivityDestroyed({ isLapis: true, isFinishing: () => true, close() {}, [Symbol.dispose]() {} });
  assert.equal(state.closed, 1);
  await player.close();
  await assert.rejects(player.presentation()[Symbol.asyncIterator]().next(), { code: "HARDWARE_UNAVAILABLE" });
});

test("the first video of a Worker leaves the files of the program alone", async () => {
  const { host, state } = await createVideoEnv();
  const player = await host.open({ openStream: async () => new Blob(["x"]).stream() });
  await player.close();
  assert.deepEqual(state.unlinked, []);
});

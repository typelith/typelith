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

function makeRecordStubs() {
  return {
    "@typelith/bindgen-android/context": `
      export const application = () => ({});
      export const hasPermission = () => state.granted ?? true;
      export const permissionAsked = () => state.permAsked ?? false;
      export const requestPermissions = async () => { state.asked++; state.permAsked = true; if (state.grantOnRequest) state.granted = true; };
      export const ensurePermissions = async () => { state.asked++; };
    `,
    "lith:fs": `
      export const readdirSync = () => [];
      export const unlinkSync = p => { state.unlinked.push(p); };
      export const statSync = () => ({ size: 12 });
      export const readStream = () => new ReadableStream({ start(c) { c.enqueue(new Uint8Array(12)); c.close(); } });
    `,
    "../../gen/android-record.gen.js": `
      const disp = (o = {}) => ({ ...o, close() {}, [Symbol.dispose]() {} });
      export class Context {
        constructor() {}
        getCacheDir() { return disp({ getPath: () => "/tmp/cache" }); }
      }
      export const MediaRecorder_AudioSource = { MIC: 1 };
      export const MediaRecorder_OutputFormat = { THREE_GPP: 1, MPEG_4: 2, OGG: 11 };
      export const MediaRecorder_AudioEncoder = { AMR_NB: 1, AAC: 3, OPUS: 7 };
      export const MediaRecorder = {
        create() {
          const rec = { format: 0, encoder: 0, rate: 0, bits: 0, path: "" };
          return disp({
            setAudioSource(s) { rec.source = s; },
            setOutputFormat(f) { rec.format = f; },
            setAudioEncoder(e) { rec.encoder = e; },
            setAudioSamplingRate(r) { rec.rate = r; },
            setAudioEncodingBitRate(b) { rec.bits = b; },
            setOutputFile(p) { rec.path = p; },
            async prepare() {},
            async start() { if (state.broken) throw new Error("start failed"); state.started.push(rec); },
            async stop() {},
            async release() {},
          });
        },
      };
    `,
  };
}

test("on Android a recording format it does not write is refused before the microphone is asked for", async () => {
  const state = { started: [], unlinked: [], asked: 0, broken: false };
  const { record } = await importWithStubs(new URL("../src/host/record/android.ts", import.meta.url), makeRecordStubs(), state);
  for (const mimeType of ["audio/webm", "audio/ogg; codecs=vorbis", 'audio/mp4; CODECS = "opus"', "audio/3gpp; codecs=mp4a.40.2"]) {
    await assert.rejects(record({ mimeType }), { code: "UNSUPPORTED_OPTION" });
  }
  assert.deepEqual({ started: state.started, asked: state.asked }, { started: [], asked: 0 });
  for (const mimeType of [undefined, "audio/ogg; codecs=opus", "Audio/MP4", 'audio/mp4; codecs="mp4a.40.2"', "audio/3gpp; codecs=samr"]) {
    const rec = await record({ mimeType });
    await rec.close();
  }
  assert.deepEqual(state.started.map(r => r.encoder), [3, 7, 3, 3, 1]);
  state.broken = true;
  await assert.rejects(record(), { code: "HARDWARE_UNAVAILABLE" });
  assert.ok(state.unlinked.length > 0, "failed start cleans up output file");
});

// An emulator records with 44100 for every encoder all the same, so its test does not show this.
test("each recording format asks for a rate and a bit rate that its encoder has (LH-50)", async () => {
  const state = { started: [], unlinked: [], asked: 0, broken: false };
  const { record } = await importWithStubs(new URL("../src/host/record/android.ts", import.meta.url), makeRecordStubs(), state);
  const asked = [];
  for (const mimeType of ["audio/mp4", "audio/3gpp", "audio/ogg"]) {
    const rec = await record({ mimeType });
    const last = state.started.at(-1);
    asked.push(`${mimeType}: encoder ${last.encoder}, rate ${last.rate}, bits ${last.bits}`);
    await rec.close();
  }
  assert.deepEqual(asked, [
    "audio/mp4: encoder 3, rate 44100, bits 96000", // AAC
    "audio/3gpp: encoder 1, rate 8000, bits 12200", // AMR-NB has this rate alone
    "audio/ogg: encoder 7, rate 48000, bits 96000", // Opus has 8000, 12000, 16000, 24000 and 48000
  ]);
});

test("audio/record permission.get() never asks and permission.request() asks and returns the new state", async () => {
  const state = { started: [], unlinked: [], asked: 0, broken: false, granted: false, permAsked: false, grantOnRequest: true };
  const { permission } = await importWithStubs(new URL("../src/host/record/android.ts", import.meta.url), makeRecordStubs(), state);
  assert.equal(await permission.get(), "prompt");
  assert.equal(state.asked, 0);
  assert.equal(await permission.request(), "granted");
  assert.equal(state.asked, 1);
  assert.equal(await permission.get(), "granted");
  assert.equal(await permission.request(), "granted");
  assert.equal(state.asked, 1, "already granted does not ask again");
});

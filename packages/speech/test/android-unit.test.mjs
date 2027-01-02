// @lapisui/speech on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";

const REC_STUB = `
  const dispose = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
  export const application = () => ({});
  export const hasPermission = () => true;
  export const permissionAsked = () => false;
  export const requestPermissions = async () => {};
  export const Build_VERSION = { SDK_INT: 33 };
  export const RecognizerIntent = {
    ACTION_RECOGNIZE_SPEECH: "a", EXTRA_LANGUAGE_MODEL: "m", LANGUAGE_MODEL_FREE_FORM: "f",
    EXTRA_PARTIAL_RESULTS: "p", EXTRA_LANGUAGE: "l",
  };
  export const Intent = {
    create: () => dispose({ putExtra: () => dispose(), putExtraStringBoolean: () => dispose() }),
  };
  export class ArrayList {
    constructor(arr) { this._arr = arr; }
    isEmpty() { return this._arr.length === 0; }
    get(i) { return dispose({ toString: () => this._arr[i] }); }
    close() {}
    [Symbol.dispose]() {}
  }
  export const RecognitionListener = {
    implement(methods) {
      return { methods, ref() { return this; }, unref() { return this; }, close() {}, [Symbol.dispose]() {} };
    },
  };
  export class SpeechRecognizer {
    static RESULTS_RECOGNITION = "results";
    static ERROR_NO_MATCH = 7;
    static ERROR_SPEECH_TIMEOUT = 6;
    static ERROR_INSUFFICIENT_PERMISSIONS = 9;
    static ERROR_LANGUAGE_NOT_SUPPORTED = 12;
    static isRecognitionAvailable() { return true; }
    static async createSpeechRecognizer() { return new SpeechRecognizer({}); }
    constructor(raw) { this._raw = raw; }
    async setRecognitionListener(l) { state.listener = l.methods; }
    async startListening() { state.onStart?.(state.listener); }
    async stopListening() {}
    async destroy() {}
    close() {}
    [Symbol.dispose]() {}
  }
`;

test("recognize feed drains queued transcripts, throws error once, then returns done", async () => {
  const prevMock = globalThis.__lithJniShim;
  globalThis.__lithJniShim = {
    staticMethod: (cls, name) => {
      if (cls === "android.speech.SpeechRecognizer" && name === "isOnDeviceRecognitionAvailable") return () => true;
      if (cls === "android.speech.SpeechRecognizer" && name === "createOnDeviceSpeechRecognizer") return async () => ({});
      return undefined;
    },
  };
  try {
    const { host, fixture } = await androidHost(new URL("../src/host/recognize/android.ts?test=r2-feed", import.meta.url), `
      export const state = {};
      ${REC_STUB}
      export const makeBundle = items => dispose({ getStringArrayList: () => dispose({ as: () => items }) });
    `);
    fixture.state.onStart = (l) => {
      l.onPartialResults(fixture.makeBundle(["hello"]));
      l.onError(12); // ERROR_LANGUAGE_NOT_SUPPORTED with onDeviceOnly -> ON_DEVICE_UNAVAILABLE
    };
    const feed = host.recognize({ language: "en-US", onDeviceOnly: true });
    const it = feed[Symbol.asyncIterator]();
    assert.deepEqual(await it.next(), { done: false, value: { text: "hello", final: false } });
    await assert.rejects(it.next(), { code: "ON_DEVICE_UNAVAILABLE" });
    assert.deepEqual(await it.next(), { done: true, value: undefined });
    await feed.close();

    const caller = new AbortController();
    fixture.state.onStart = undefined;
    const bySignal = host.recognize({ language: "en-US", onDeviceOnly: true, signal: caller.signal });
    const waiting = bySignal[Symbol.asyncIterator]().next();
    caller.abort();
    assert.equal((await waiting).done, true);
  } finally {
    globalThis.__lithJniShim = prevMock;
  }
});

test("speech recognize and speak map Android error codes cleanly", async () => {
  const prevMock = globalThis.__lithJniShim;
  globalThis.__lithJniShim = {
    staticMethod: (cls, name) => {
      if (cls === "android.speech.SpeechRecognizer" && name === "isOnDeviceRecognitionAvailable") return () => true;
      if (cls === "android.speech.SpeechRecognizer" && name === "createOnDeviceSpeechRecognizer") return async () => ({});
      return undefined;
    },
  };
  try {
    const { host: rec, fixture } = await androidHost(new URL("../src/host/recognize/android.ts?test=r2-allow", import.meta.url), `
      export const state = {};
      ${REC_STUB}
    `);
    fixture.state.onStart = (l) => { l.onError(5); }; // ERROR_CLIENT -> INTERNAL
    const feed = rec.recognize({ language: "en-US", onDeviceOnly: true });
    await assert.rejects(feed[Symbol.asyncIterator]().next(), e => e.code === "INTERNAL" && /5/.test(e.message));
    await feed.close();

    fixture.state.onStart = (l) => { l.onError(9); }; // ERROR_INSUFFICIENT_PERMISSIONS -> PERMISSION_DENIED
    const feed2 = rec.recognize({ language: "en-US", onDeviceOnly: true });
    await assert.rejects(feed2[Symbol.asyncIterator]().next(), { code: "PERMISSION_DENIED" });
    await feed2.close();

    const { host: denied } = await androidHost(new URL("../src/host/recognize/android.ts?test=r2-denied", import.meta.url), `
      export const state = {};
      ${REC_STUB.replace("export const hasPermission = () => true;", "export const hasPermission = () => false;")}
    `);
    assert.deepEqual(await denied.permission.get(), { microphone: "prompt", recognition: "not-required" });
    const noPerm = denied.recognize({ language: "en-US", onDeviceOnly: true });
    await assert.rejects(noPerm[Symbol.asyncIterator]().next(), { code: "PERMISSION_DENIED" });
  } finally {
    globalThis.__lithJniShim = prevMock;
  }

  const { host: tts } = await androidHost(new URL("../src/host/android.ts?test=r2-allow", import.meta.url), `
    const dispose = (extra = {}) => ({ ...extra, close() {}, [Symbol.dispose]() {} });
    export const application = () => ({});
    export const Context = class { constructor() {} };
    export const Intent = {};
    export const Locale = { forLanguageTag: () => dispose() };
    export const TextToSpeech_Engine = { INTENT_ACTION_TTS_SERVICE: "tts" };
    export const Voice = class {};
    let progressCb;
    export const TextToSpeech_OnInitListener = {
      implement(m) { return { ...m, ref() { return this; }, close() {}, [Symbol.dispose]() {} }; },
    };
    export const TextToSpeech = {
      SUCCESS: 0, LANG_AVAILABLE: 0, QUEUE_ADD: 1,
      create(_app, listener) {
        setImmediate(() => listener.onInit(0));
        return dispose({
          setOnUtteranceProgressListener(cb) { progressCb = cb; },
          async speak() {
            setImmediate(() => progressCb.def.methods.onError.call(dispose(), "u1", 42));
            return 0;
          },
          async stop() {},
          async shutdown() {},
        });
      },
    };
  `);
  const utt = await tts.speak("hi");
  await assert.rejects(utt.finished, e => e.code === "INTERNAL" && /42/.test(e.message));
});

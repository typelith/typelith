// Android: @lapisui/speech main entry over `jni` of `lith:ffi` on framework TextToSpeech (no handwritten Java).
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { application } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  Context, Intent, Locale, TextToSpeech, TextToSpeech_Engine, TextToSpeech_OnInitListener, Voice,
} from "../gen/android.gen.js";

let appContext: Context | undefined;
const app = (): Context => appContext ??= new Context(application());
let nextUtteranceId = 1;

async function shutdownTts(tts: TextToSpeech): Promise<void> {
  try { await tts.shutdown(); } catch {}
  finally { tts.close(); }
}

/** Iterates all voices of `tts`; passes each Voice handle to `visit` (which must not retain it). */
async function eachVoice(tts: TextToSpeech, visit: (voice: Voice) => boolean | void): Promise<void> {
  using voices = await tts.getVoices();
  if (voices === null) return;
  using iter = voices.iterator();
  if (iter === null) return;
  while (iter.hasNext()) {
    using raw = iter.next();
    if (raw === null) continue;
    using voice = new Voice(raw.as("android.speech.tts.Voice"));
    if (visit(voice) === true) break;
  }
}

export const voices: typeof Contract.voices = async () => {
  try {
    // Without an engine there is no voice. An engine that is there and does not start is an error.
    using pm = app().getPackageManager();
    if (pm === null) return [];
    using queryIntent = Intent.create(TextToSpeech_Engine.INTENT_ACTION_TTS_SERVICE);
    using services = pm.queryIntentServices(queryIntent, 0);
    if (services === null || services.isEmpty()) return [];

    const ready = Promise.withResolvers<number>();
    using onInit = TextToSpeech_OnInitListener.implement({
      onInit(status) { ready.resolve(status); },
    }, 0).ref();
    const tts = TextToSpeech.create(application(), onInit);
    try {
      const status = await ready.promise;
      if (status !== TextToSpeech.SUCCESS) throw new PlatformError("HARDWARE_UNAVAILABLE", "the TTS engine does not start");
      const out: Contract.Voice[] = [];
      await eachVoice(tts, v => {
        const name = v.getName();
        if (name === null) return;
        using loc = v.getLocale();
        const tag = loc?.toLanguageTag() ?? "und";
        out.push({ id: name, name, language: tag });
      });
      return out;
    } finally {
      await shutdownTts(tts);
    }
  } catch (e) {
    throw e instanceof PlatformError ? e : javaError(e);
  }
};

/** Takes the voice, or the language, asked for; returns the refusal reason when this device has none such. */
async function chooseVoice(tts: TextToSpeech, voiceId: string | undefined, language: string | undefined): Promise<string | null> {
  if (voiceId !== undefined && voiceId !== "") {
    let matched = false;
    let refused: string | null = null;
    await eachVoice(tts, v => {
      if (v.getName() !== voiceId) return;
      matched = true;
      if (tts.setVoice(v) !== TextToSpeech.SUCCESS) refused = "the voice " + voiceId + " cannot be used";
      return true;
    });
    return matched ? refused : "no voice " + voiceId;
  }
  if (language !== undefined && language !== "") {
    using loc = Locale.forLanguageTag(language);
    if (tts.setLanguage(loc) < TextToSpeech.LANG_AVAILABLE) return "no voice for " + language;
  }
  return null;
}

class AndroidUtterance implements Contract.Utterance {
  readonly finished: Promise<void>;
  readonly #onClose: () => Promise<void>;
  #closed = false;

  constructor(finished: Promise<void>, onClose: () => Promise<void>) {
    this.finished = finished;
    this.#onClose = onClose;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#onClose();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const speak: typeof Contract.speak = async (text, options) => {
  const uttId = "lith-utt-" + nextUtteranceId++;
  const done = Promise.withResolvers<void>();
  let settled = false;
  let closed = false;
  let tts: TextToSpeech | null = null;
  let initListener: jni.Implementation<"android.speech.tts.TextToSpeech$OnInitListener"> | null = null;
  let progressExt: jni.Extension<"android.speech.tts.UtteranceProgressListener", readonly []> | null = null;
  let progressObj: jni.Instance<"android.speech.tts.UtteranceProgressListener"> | null = null;

  const cleanup = async (stopFirst: boolean): Promise<void> => {
    const t = tts; tts = null;
    const il = initListener; initListener = null;
    const po = progressObj; progressObj = null;
    const pe = progressExt; progressExt = null;
    if (t !== null) {
      try { if (stopFirst) await t.stop(); } catch {}
      await shutdownTts(t);
    }
    il?.close();
    po?.close();
    pe?.close();
  };

  const settle = (err?: unknown): void => {
    if (settled) return;
    settled = true;
    if (err !== undefined) done.reject(err);
    else done.resolve();
  };

  const ready = Promise.withResolvers<number>();
  try {
    initListener = TextToSpeech_OnInitListener.implement({
      onInit(status) { ready.resolve(status); },
    }, 0).ref();
    tts = TextToSpeech.create(application(), initListener);
  } catch (e) {
    await cleanup(false);
    settle(new PlatformError("HARDWARE_UNAVAILABLE", e));
    return new AndroidUtterance(done.promise, async () => {});
  }

  void (async () => {
    const status = await ready.promise;
    const il = initListener; initListener = null;
    il?.close();
    if (closed || tts === null) { await cleanup(false); return; }
    if (status !== TextToSpeech.SUCCESS) {
      await cleanup(false);
      settle(new PlatformError("HARDWARE_UNAVAILABLE", "no TTS engine available"));
      return;
    }
    try {
      const refused = await chooseVoice(tts, options?.voiceId, options?.language);
      if (closed || tts === null) { await cleanup(false); return; }
      if (refused !== null) {
        await cleanup(false);
        settle(new PlatformError("UNSUPPORTED_OPTION", refused));
        return;
      }
      // UtteranceProgressListener runs on a TTS Binder thread (never UI).
      progressExt = jni.find("android.speech.tts.UtteranceProgressListener").extend({
        arguments: [],
        methods: {
          onStart: {
            arguments: ["java.lang.String?"], return: "void", timeout: 0,
            call(self) { self.close(); },
          },
          onDone: {
            arguments: ["java.lang.String?"], return: "void", timeout: 0,
            call(self) {
              self.close();
              void cleanup(false);
              settle();
            },
          },
          onErrorLegacy: {
            name: "onError",
            arguments: ["java.lang.String?"], return: "void", timeout: 0,
            call(self) {
              self.close();
              void cleanup(false);
              settle(new PlatformError("INTERNAL", "TTS utterance failed"));
            },
          },
          onError: {
            name: "onError",
            arguments: ["java.lang.String?", "int"], return: "void", timeout: 0,
            call(self, _id, code) {
              self.close();
              void cleanup(false);
              settle(new PlatformError("INTERNAL", "TTS error " + code));
            },
          },
        },
      }).ref();
      progressObj = progressExt.create();
      tts.setOnUtteranceProgressListener(progressObj);
      const res = await tts.speak(text, TextToSpeech.QUEUE_ADD, null, uttId);
      if (res !== TextToSpeech.SUCCESS) {
        await cleanup(false);
        settle(new PlatformError("HARDWARE_UNAVAILABLE", "TextToSpeech.speak failed"));
      }
    } catch (e) {
      await cleanup(false);
      settle(e instanceof PlatformError ? e : new PlatformError("HARDWARE_UNAVAILABLE", e));
    }
  })();

  return new AndroidUtterance(done.promise, async () => {
    closed = true;
    await cleanup(true);
    settle();
  });
};

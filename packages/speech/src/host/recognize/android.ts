// Android @lapisui/speech/recognize over `jni` of `lith:ffi` (no handwritten Java):
// RECORD_AUDIO permission + strict API 31+ on-device verification (never silently falls back to cloud).
import { jni } from "lith:ffi";
import type * as Contract from "../../contract.d.ts";
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import { aborted, queued } from "@lapisui/capability-types/feed";
import { application, hasPermission, permissionAsked, requestPermissions as requestRuntimePermissions } from "@typelith/bindgen-android/context";
import {
  ArrayList, Build_VERSION, Intent, RecognitionListener, RecognizerIntent, SpeechRecognizer,
  type Bundle,
} from "../../gen/android-recognize.gen.js";

const RECORD_AUDIO = "android.permission.RECORD_AUDIO";
const ERROR_LANGUAGE_NOT_SUPPORTED = 12; // SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED (API 31)

// API 31+ on-device SpeechRecognizer APIs (android.jar baseline is API 29); resolved lazily only on API 31+.
const isOnDeviceAvailable31 = jni.find("android.speech.SpeechRecognizer").staticMethod("isOnDeviceRecognitionAvailable", {
  arguments: ["android.content.Context"], return: "boolean",
});
const createOnDevice31 = jni.find("android.speech.SpeechRecognizer").staticMethod("createOnDeviceSpeechRecognizer", {
  arguments: ["android.content.Context"], return: "android.speech.SpeechRecognizer", thread: "main",
});

function micPerm(): Contract.SpeechPermission {
  if (hasPermission(RECORD_AUDIO)) return "granted";
  return permissionAsked(RECORD_AUDIO) ? "denied" : "prompt";
}

function isOnDeviceAvailable(): boolean {
  return Build_VERSION.SDK_INT >= 31 && isOnDeviceAvailable31(application());
}

function firstTranscript(bundle: Bundle | null): string | null {
  if (bundle === null) return null;
  using list = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
  if (list === null) return null;
  using arr = new ArrayList(list.as("java.util.ArrayList"));
  if (arr.isEmpty()) return null;
  using item = arr.get(0);
  return item === null ? null : item.toString();
}

export const permission: typeof Contract.permission = {
  async get() {
    return { microphone: micPerm(), recognition: "not-required" };
  },
  async request() {
    if (micPerm() !== "granted") {
      await requestRuntimePermissions([RECORD_AUDIO], "request microphone permission");
    }
    return { microphone: micPerm(), recognition: "not-required" };
  },
};

export const recognize: typeof Contract.recognize = options => queued<Contract.Transcript>(async (emit, signal, end) => {
  const ctx = application();
  // Check strict on-device support BEFORE opening the microphone; never fall back to cloud.
  if (options.onDeviceOnly && !isOnDeviceAvailable()) {
    throw new PlatformError("ON_DEVICE_UNAVAILABLE", "on-device speech recognition is not available on this device");
  }
  if (!options.onDeviceOnly && !SpeechRecognizer.isRecognitionAvailable(ctx)) {
    throw new PlatformError("HARDWARE_UNAVAILABLE", "no speech recognition service installed on this device");
  }
  if (micPerm() !== "granted") throw new PlatformError("PERMISSION_DENIED");
  if (signal.aborted) return;

  let sr: SpeechRecognizer | null = null;
  let listener: jni.Implementation<"android.speech.RecognitionListener"> | null = null;
  const failed = Promise.withResolvers<never>();
  failed.promise.catch(() => {});

  // RecognitionListener runs on Android's main Looper (UI thread): timeout: 0 ensures the UI never waits on TS.
  listener = RecognitionListener.implement({
    onReadyForSpeech(b) { b?.close(); },
    onBeginningOfSpeech() {},
    onRmsChanged() {},
    onBufferReceived() {},
    onEndOfSpeech() {},
    onEvent(_t, b) { b?.close(); },
    onPartialResults(partial) {
      using b = partial;
      const text = firstTranscript(b);
      if (text !== null) emit({ text, final: false });
    },
    onResults(results) {
      using b = results;
      const text = firstTranscript(b);
      if (text !== null) emit({ text, final: true });
      end();
    },
    onError(error) {
      // Nothing was said: the recognition ends, it did not fail.
      if (error === SpeechRecognizer.ERROR_NO_MATCH || error === SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
        end();
        return;
      }
      const code: PlatformErrorCode = error === SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ? "PERMISSION_DENIED"
        : (options.onDeviceOnly && error === ERROR_LANGUAGE_NOT_SUPPORTED) ? "ON_DEVICE_UNAVAILABLE"
        : "INTERNAL";
      failed.reject(new PlatformError(code, "SpeechRecognizer error " + error));
    },
  }, 0).ref();

  try {
    sr = options.onDeviceOnly
      ? new SpeechRecognizer(await createOnDevice31(ctx))
      : await SpeechRecognizer.createSpeechRecognizer(ctx);
    if (sr === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "no speech recognition service installed");
    if (signal.aborted) return;
    await sr.setRecognitionListener(listener);
    using intent = Intent.create(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
    using i1 = intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
    using i2 = intent.putExtraStringBoolean(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
    if (options.language !== undefined && options.language !== "") {
      using _i3 = intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, options.language);
    }
    await sr.startListening(intent);
    await Promise.race([aborted(signal), failed.promise]);
  } catch (e) {
    throw e instanceof PlatformError ? e : new PlatformError("INTERNAL", e);
  } finally {
    if (sr !== null) {
      try { await sr.stopListening(); } catch {}
      try { await sr.destroy(); } catch {}
      sr.close();
    }
    listener?.close();
  }
}, options.signal);

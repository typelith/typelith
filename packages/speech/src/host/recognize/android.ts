import { requestRuntimePermissions } from "@typelith/bindgen-android/resources";
// Android @lapisui/speech/recognize (isolated module speech_recognize_android):
// RECORD_AUDIO permission + strict API 31+ on-device verification (never silently falls back to cloud).
import type * as Contract from "../../contract.d.ts";
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { LapisHost, LapisSpeech, type Context } from "../../gen/android-recognize.gen.js";
import { recognizeApplicationContext } from "./android-bridge.js";

const RECORD_AUDIO = "android.permission.RECORD_AUDIO";
const PERMISSION_GRANTED = 0;

function micPerm(app: Context): Contract.SpeechPermission {
  if (app.checkSelfPermission(RECORD_AUDIO) === PERMISSION_GRANTED) return "granted";
  return LapisHost.permissionAsked(RECORD_AUDIO) ? "denied" : "prompt";
}

export const getPermissions: typeof Contract.getPermissions = async () => ({
  microphone: micPerm(recognizeApplicationContext()),
  recognition: "not-required",
});

export const requestPermissions: typeof Contract.requestPermissions = async () => {
  const app = recognizeApplicationContext();
  if (micPerm(app) !== "granted") {
    await requestRuntimePermissions((names, done) => LapisHost.requestRuntimePermissions(names, done), [RECORD_AUDIO], "request microphone permission");
  }
  return { microphone: micPerm(app), recognition: "not-required" };
};

export const recognize: typeof Contract.recognize = async options => {
  const app = recognizeApplicationContext();
  // Check strict on-device support BEFORE opening the microphone; never fall back to cloud.
  if (options.onDeviceOnly && !LapisSpeech.isOnDeviceRecognitionAvailable(app)) {
    throw new PlatformError("ON_DEVICE_UNAVAILABLE", "on-device speech recognition is not available on this device");
  }
  if (!options.onDeviceOnly && !LapisSpeech.isRecognitionAvailable(app)) {
    throw new PlatformError("HARDWARE_UNAVAILABLE", "no speech recognition service installed on this device");
  }
  if (micPerm(app) !== "granted") throw new PlatformError("PERMISSION_DENIED");
  let id = 0;
  const feed = queuedFeed<Contract.Transcript>(() => {
    if (id > 0) {
      const cur = id;
      id = 0;
      LapisSpeech.stopRecognition(cur);
    }
  });
  const started = LapisSpeech.startRecognition(app, options.language, options.onDeviceOnly, (kind, text, errCode, errMsg) => {
    if (kind === 0 || kind === 1) {
      if (text !== undefined) feed.push({ text, final: kind === 1 });
    } else if (kind === 2) {
      feed.end();
    } else if (kind === 3) {
      const code: PlatformErrorCode = errCode === "PERMISSION_DENIED" || errCode === "ON_DEVICE_UNAVAILABLE"
        || errCode === "HARDWARE_UNAVAILABLE" ? errCode : "INTERNAL";
      feed.fail(new PlatformError(code, errMsg ?? errCode));
    }
  });
  if (started === -2) throw new PlatformError("ON_DEVICE_UNAVAILABLE", "on-device speech recognition is unavailable");
  if (started <= 0) throw new PlatformError("HARDWARE_UNAVAILABLE", "no speech recognition service installed");
  id = started;
  return feed;
};

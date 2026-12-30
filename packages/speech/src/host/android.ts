// Android: @lapisui/speech main entry: zero-permission framework TextToSpeech via LapisSpeech.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type PlatformErrorCode } from "@lapisui/capability-types";
import { LapisSpeech } from "../gen/android.gen.js";
import { applicationContext } from "./android-bridge.js";

function parseSpeechError(raw: string): PlatformError {
  const sep = raw.indexOf(":");
  const codeStr = sep > 0 ? raw.slice(0, sep) : "INTERNAL";
  const msg = sep > 0 ? raw.slice(sep + 1) : raw;
  const code: PlatformErrorCode = codeStr === "HARDWARE_UNAVAILABLE" || codeStr === "UNSUPPORTED_OS" || codeStr === "UNSUPPORTED_OPTION"
    ? codeStr : "INTERNAL";
  return new PlatformError(code, msg);
}

export const listVoices: typeof Contract.listVoices = async () => {
  const app = applicationContext();
  return new Promise<readonly Contract.Voice[]>((resolve, reject) => {
    LapisSpeech.listVoices(app, (rows, error) => {
      if (error !== undefined && error !== "") {
        reject(parseSpeechError(error));
        return;
      }
      const out: Contract.Voice[] = [];
      for (const row of rows ?? []) {
        if (row === undefined) continue;
        const parts = row.split("\t");
        if (parts.length >= 3) out.push({ id: parts[0]!, name: parts[1]!, language: parts[2]! });
      }
      resolve(out);
    });
  });
};

class AndroidUtterance implements Contract.Utterance {
  readonly finished: Promise<void>;
  readonly #id: number;
  readonly #onClose: () => void;
  #closed = false;

  constructor(id: number, finished: Promise<void>, onClose: () => void) {
    this.#id = id;
    this.finished = finished;
    this.#onClose = onClose;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#id > 0) LapisSpeech.stopSpeak(this.#id);
    this.#onClose();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const speak: typeof Contract.speak = async (text, options) => {
  const app = applicationContext();
  let resolveFinished: (() => void) | undefined;
  let rejectFinished: ((err: unknown) => void) | undefined;
  let settled = false;
  const finished = new Promise<void>((res, rej) => {
    resolveFinished = res;
    rejectFinished = rej;
  });
  const id = LapisSpeech.speak(app, text, options?.voiceId, options?.language, err => {
    if (settled) return;
    settled = true;
    if (err !== undefined && err !== "") rejectFinished?.(parseSpeechError(err));
    else resolveFinished?.();
  });
  return new AndroidUtterance(id, finished, () => {
    if (!settled) {
      settled = true;
      resolveFinished?.();
    }
  });
};

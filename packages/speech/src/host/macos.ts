// macOS text to speech: AVSpeechSynthesizer through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh)
// and @typelith/bindgen-darwin. Recognition (the "./recognize" entry) is not implemented here.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as AV from "../gen/macos.gen.js";

let installed = false;
function install(): void {
  if (!installed) { AV.installTransport(swiftTransport("AVFAudio")); installed = true; }
}

export const listVoices: typeof Contract.listVoices = async () => {
  install();
  const out: Contract.Voice[] = [];
  for (const voice of AV.AVSpeechSynthesisVoice.speechVoices()) {
    out.push({ id: voice.identifier(), name: voice.name(), language: voice.language() });
    await voice.close();
  }
  return out;
};
listVoices satisfies typeof Contract.listVoices;

/** An utterance that never starts: the contract reports a voice the device does not have through `finished`. */
function unspoken(what: string): Contract.Utterance {
  const finished = Promise.reject<void>(new PlatformError("UNSUPPORTED_OPTION", what));
  finished.catch(() => {});
  const close = async (): Promise<void> => {};
  return { finished, close, [Symbol.asyncDispose]: close };
}

export const speak: typeof Contract.speak = async (text, options) => {
  install();
  let voice: AV.AVSpeechSynthesisVoice | undefined;
  if (options?.voiceId !== undefined) {
    // the system may answer an unknown identifier with another voice
    if ((await listVoices()).some(v => v.id === options.voiceId)) voice = AV.AVSpeechSynthesisVoice.initIdentifier(options.voiceId);
    if (voice === undefined) return unspoken(`no voice ${options.voiceId}`);
  } else if (options?.language !== undefined) {
    voice = AV.AVSpeechSynthesisVoice.initLanguage(options.language);
    if (voice === undefined) return unspoken(`no voice for ${options.language}`);
  }
  const utterance = AV.AVSpeechUtterance.initString(text);
  if (voice !== undefined) utterance.setVoice(voice);
  // one synthesizer for each utterance: closing it stops this one and no other
  const synthesizer = AV.AVSpeechSynthesizer.init();
  const { promise: finished, resolve } = Promise.withResolvers<void>();
  let over = false;
  const end = async (): Promise<void> => {
    if (over) return;
    over = true;
    synthesizer.setDelegate(undefined);
    for (const handle of [synthesizer, delegate, utterance, voice]) await handle?.close();
    resolve();
  };
  const ended = (from: AV.AVSpeechSynthesizer, spoken: AV.AVSpeechUtterance): void => {
    void from.close();
    void spoken.close();
    void end();
  };
  const delegate = AV.Lith_AVSpeechSynthesizerDelegate.init(ended, ended);
  synthesizer.setDelegate(delegate);
  synthesizer.speak(utterance);
  const close = async (): Promise<void> => {
    if (!over) synthesizer.stopSpeaking({ kind: "immediate" });
    await end();
  };
  return { finished, close, [Symbol.asyncDispose]: close };
};
speak satisfies typeof Contract.speak;

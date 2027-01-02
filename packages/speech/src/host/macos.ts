// macOS text to speech: AVSpeechSynthesizer through `lith bindgen objc --ffi` (../gen/macos.gen.ts, bindgen/darwin/gen-objc.sh).
// Recognition (the "./recognize" entry) is not implemented here.
import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";
import * as AV from "../gen/macos.gen.js";

export const listVoices: typeof Contract.listVoices = async () => {
  const out: Contract.Voice[] = [];
  for (const voice of AV.AVSpeechSynthesisVoice.speechVoices()) {
    using v = voice;
    out.push({ id: v.identifier, name: v.name, language: v.language });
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
  let voice: AV.AVSpeechSynthesisVoice | null = null;
  if (options?.voiceId !== undefined) {
    // the system may answer an unknown identifier with another voice
    if ((await listVoices()).some(v => v.id === options.voiceId)) voice = AV.AVSpeechSynthesisVoice.voiceWithIdentifier(options.voiceId);
    if (voice === null) return unspoken(`no voice ${options.voiceId}`);
  } else if (options?.language !== undefined) {
    voice = AV.AVSpeechSynthesisVoice.voiceWithLanguage(options.language);
    if (voice === null) return unspoken(`no voice for ${options.language}`);
  }
  const utterance = AV.AVSpeechUtterance.initWithString(text);
  if (voice !== null) utterance.voice = voice;
  // one synthesizer for each utterance: closing it stops this one and no other
  const synthesizer = AV.AVSpeechSynthesizer.init();
  const { promise: finished, resolve } = Promise.withResolvers<void>();
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    synthesizer.delegate = null;
    for (const handle of [synthesizer, delegate, utterance, voice]) handle?.close();
    resolve();
  };
  const ended = (from: AV.AVSpeechSynthesizer, spoken: AV.AVSpeechUtterance): void => {
    from.close();
    spoken.close();
    // detach and release after returning to AVSpeechSynthesizer's callback thread
    queueMicrotask(end);
  };
  const delegate = AV.implementAVSpeechSynthesizerDelegate({
    speechSynthesizerDidFinishSpeechUtterance: ended,
    speechSynthesizerDidCancelSpeechUtterance: ended,
  }).ref();
  synthesizer.delegate = delegate;
  synthesizer.speakUtterance(utterance);
  const close = async (): Promise<void> => {
    if (!over) synthesizer.stopSpeakingAtBoundary(AV.AVSpeechBoundaryImmediate);
    end();
  };
  return { finished, close, [Symbol.asyncDispose]: close };
};
speak satisfies typeof Contract.speak;

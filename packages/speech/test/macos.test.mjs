// What the host asks AVSpeechSynthesisVoice, without a Mac. The real one: packages/lapis-capability-types/test/macos-packages.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("a voice that is not in the system's list is refused, whatever the system makes of its identifier", async () => {
  const state = { spoken: [] };
  const host = await importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    "../gen/macos.gen.js": `
      export const AVSpeechBoundaryImmediate = 0n;
      const voice = (id) => ({ identifier: id, name: id, language: "en-US", close() {}, [Symbol.dispose]() {} });
      export const AVSpeechSynthesisVoice = { speechVoices: () => [voice("one"), voice("two")], voiceWithIdentifier: (id) => voice(id === "two" ? "two" : "one") };
      export const AVSpeechUtterance = { initWithString: () => ({ voice: null, close() {} }) };
      export const implementAVSpeechSynthesizerDelegate = (methods) => ({ methods, ref() { return this; }, close() {} });
      export const AVSpeechSynthesizer = { init: () => ({
        delegate: null, close() {},
        speakUtterance(u) { state.spoken.push(u.voice.identifier); this.delegate.methods.speechSynthesizerDidFinishSpeechUtterance(this, u); },
        stopSpeakingAtBoundary() { return true; },
      }) };`,
  }, state);
  await assert.rejects((await host.speak("x", { voiceId: "none" })).finished, { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(state.spoken, []);
  await (await host.speak("x", { voiceId: "two" })).finished;
  assert.deepEqual(state.spoken, ["two"]);
});

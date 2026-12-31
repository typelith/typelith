// What the host asks AVSpeechSynthesisVoice, without a Mac. The real one: packages/bindgen-darwin/test/packages.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("a voice that is not in the system's list is refused, whatever the system makes of its identifier", async () => {
  const state = { spoken: [] };
  const host = await importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    "@typelith/bindgen-darwin": "export const swiftTransport = () => undefined;",
    "../gen/macos.gen.js": `
      export const installTransport = () => {};
      const voice = (id) => ({ identifier: () => id, name: () => id, language: () => "en-US", async close() {} });
      export const AVSpeechSynthesisVoice = { speechVoices: () => [voice("one"), voice("two")], initIdentifier: (id) => voice(id === "two" ? "two" : "one") };
      export const AVSpeechUtterance = { initString: () => ({ setVoice(v) { this.voice = v.identifier(); }, async close() {} }) };
      export const Lith_AVSpeechSynthesizerDelegate = { init: (finished) => ({ finished, async close() {} }) };
      export const AVSpeechSynthesizer = { init: () => ({
        setDelegate(d) { this.delegate = d; }, async close() {},
        speak(u) { state.spoken.push(u.voice); this.delegate.finished(this, u); },
      }) };`,
  }, state);
  await assert.rejects((await host.speak("x", { voiceId: "none" })).finished, { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(state.spoken, []);
  await (await host.speak("x", { voiceId: "two" })).finished;
  assert.deepEqual(state.spoken, ["two"]);
});

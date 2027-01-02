// E2E program for @lapisui/speech (TextToSpeech) and /recognize (strict onDeviceOnly + RECORD_AUDIO permission).
import { voices, speak } from "@lapisui/speech";
import { permission, recognize } from "@lapisui/speech/recognize";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  const list = await voices();
  const utt = await speak("hello from lith");
  const speakCode = await code(() => utt.finished);
  await utt.close();

  const permBefore = await permission.get();
  // Strict check: onDeviceOnly rejects with ON_DEVICE_UNAVAILABLE on first read before opening mic
  const onDeviceCode = await code(() => recognize({ language: "en-US", onDeviceOnly: true })[Symbol.asyncIterator]().next());
  const cloudCode = await code(() => recognize({ language: "en-US", onDeviceOnly: false })[Symbol.asyncIterator]().next());
  logLine("speech " + JSON.stringify({ voiceCount: list.length, speakCode, permBefore, onDeviceCode, cloudCode }));

  logLine("awaiting_mic_grant");
  let permAfter = permBefore;
  for (let i = 0; i < 60; i++) {
    permAfter = await permission.get();
    if (permAfter.microphone === "granted") break;
    await new Promise<void>(r => setTimeout(r, 250));
  }
  logLine("perm_after " + JSON.stringify(permAfter));
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });

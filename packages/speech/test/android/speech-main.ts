// E2E program for @lapisui/speech (TextToSpeech) and /recognize (strict onDeviceOnly + RECORD_AUDIO permission).
import { listVoices, speak } from "@lapisui/speech";
import { getPermissions, recognize } from "@lapisui/speech/recognize";
import { logLine } from "../../../bindgen-android/test-support/log.js";

async function code(f: () => Promise<unknown>): Promise<unknown> {
  try { await f(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? String(e); }
}

async function main(): Promise<void> {
  const voices = await listVoices();
  const utt = await speak("hello from lith");
  const speakCode = await code(() => utt.finished);
  await utt.close();

  const permBefore = await getPermissions();
  // Strict check: onDeviceOnly rejects with ON_DEVICE_UNAVAILABLE before opening mic
  const onDeviceCode = await code(() => recognize({ language: "en-US", onDeviceOnly: true }));
  const cloudCode = await code(() => recognize({ language: "en-US", onDeviceOnly: false }));
  logLine("speech " + JSON.stringify({ voiceCount: voices.length, speakCode, permBefore, onDeviceCode, cloudCode }));

  logLine("awaiting_mic_grant");
  let permAfter = permBefore;
  for (let i = 0; i < 60; i++) {
    permAfter = await getPermissions();
    if (permAfter.microphone === "granted") break;
    await new Promise<void>(r => setTimeout(r, 250));
  }
  logLine("perm_after " + JSON.stringify(permAfter));
  logLine("done");
}

main().catch((e: unknown) => { logLine("error " + String(e)); });

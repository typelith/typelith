// ../android.test.mjs: something else takes the audio focus for a moment, and the player is started again.
import { jni } from "lith:ffi";
import { writeFile } from "lith:fs";
import { open } from "@lapisui/audio";
import { systemService } from "../../../bindgen-android/src/context.js";
import { logLine } from "../../../bindgen-android/test-support/log.js";

const STREAM_MUSIC = 3, AUDIOFOCUS_GAIN_TRANSIENT = 2;
const Listener = "android.media.AudioManager$OnAudioFocusChangeListener";
const requestAudioFocus = jni.find("android.media.AudioManager").method("requestAudioFocus", { arguments: [Listener, "int", "int"], return: "int" });
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

/** Half a minute of a tone: 8000 samples of 16 bits a second, one channel. */
function tone(): Uint8Array {
  const rate = 8000, samples = 30 * rate, wav = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (at: number, s: string): void => { for (let i = 0; i < s.length; i++) wav.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); text(8, "WAVEfmt "); text(36, "data");
  for (const [at, value] of [[4, 36 + samples * 2], [16, 16], [24, rate], [28, rate * 2], [40, samples * 2]] as const) wav.setUint32(at, value, true);
  for (const [at, value] of [[20, 1], [22, 1], [32, 2], [34, 16]] as const) wav.setUint16(at, value, true);
  for (let i = 0; i < samples; i++) wav.setInt16(44 + i * 2, Math.round(Math.sin(2 * Math.PI * 440 * i / rate) * 4000), true);
  return new Uint8Array(wav.buffer);
}

async function main(): Promise<void> {
  const path = "/data/user/0/dev.typelith.e2eaudio.focus/cache/tone.wav";
  await writeFile(path, tone());
  const player = await open(path);
  const state = async (): Promise<string> => { await using f = player.status(); return (await f[Symbol.asyncIterator]().next()).value!.state; };
  await player.play();
  await sleep(1000);
  const states = [await state()];
  using other = jni.find(Listener).implement({ onAudioFocusChange: { arguments: ["int"], return: "void", timeout: 0, call() {} } });
  using manager = systemService("audio")!.as("android.media.AudioManager");
  if (requestAudioFocus(manager, other, STREAM_MUSIC, AUDIOFOCUS_GAIN_TRANSIENT) !== 1) throw new Error("no focus for the other one");
  await sleep(1000);
  states.push(await state());
  await player.play();
  await sleep(2000);
  states.push(await state());
  logLine("states " + JSON.stringify(states));
}
main().catch((e: unknown) => { logLine("error " + String(e)); });

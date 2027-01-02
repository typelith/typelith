// E2E test program: main isolate and a Worker both play audio and share one process-wide audio focus + MediaSession.
import { Worker } from "lith:worker";
import { open } from "@lapisui/audio";
import { existsSync, writeFile } from "lith:fs";
import { logLine } from "../../../bindgen-android/test-support/log.js";

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function makeToneWav(seconds: number, sampleRate = 8000): Uint8Array {
  const numSamples = seconds * sampleRate;
  const dataBytes = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const writeStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, "data");
  v.setUint32(40, dataBytes, true);
  for (let i = 0; i < numSamples; i++) {
    v.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000), true);
  }
  return new Uint8Array(buf);
}

async function main(): Promise<void> {
  try {
    const wavPath = "/data/user/0/dev.typelith.e2eaudio.workers/cache/tone.wav";
    await writeFile(wavPath, makeToneWav(20));

    const player = await open(wavPath);
    const readStatus = async () => { await using f = player.status(); return (await f[Symbol.asyncIterator]().next()).value!.state; };
    await player.setNowPlaying({ title: "MainTrack", artist: "MainArtist" });
    await player.play();

    const worker = new Worker(new URL("./audio-worker.ts", import.meta.url), { workerData: wavPath });
    const started = await new Promise<unknown>(resolve => { worker.once("message", resolve); });
    if (started !== "playing") throw new Error("worker failed: " + String(started));

    // Give Android time to deliver any spurious AUDIOFOCUS_LOSS between isolates.
    await sleep(1500);
    const workerState = await new Promise<unknown>(resolve => {
      worker.once("message", resolve);
      worker.postMessage("status");
    });
    const mainState = await readStatus();
    logLine("both " + JSON.stringify({ main: mainState, worker: workerState }));

    while (!existsSync("/data/local/tmp/lith-audio-workers-1")) await sleep(100);

    // Terminate the Worker without closing its player; its dead focus token & session owner must be cleaned up.
    const exited = new Promise<unknown>(resolve => { worker.once("exit", resolve); });
    void worker.terminate();
    await exited;
    await sleep(500);
    logLine("terminated " + JSON.stringify({ main: await readStatus() }));

    while (!existsSync("/data/local/tmp/lith-audio-workers-2")) await sleep(100);

    await player.close();
    logLine("closed");
    while (!existsSync("/data/local/tmp/lith-audio-workers-3")) await sleep(100);
    logLine("done");
  } catch (e) {
    logLine("error " + (e instanceof Error ? `${e.name}: ${e.message}` : String(e)));
  }
}

void main();

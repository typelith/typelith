// E2E test program for @lapisui/audio main entry (0 microphone permissions).
import { PlatformError, open } from "@lapisui/audio";
import { existsSync, writeFile } from "lith:fs";
import { logLine } from "../../../bindgen-android/test-support/log.js";

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function makeSilentWav(seconds: number, sampleRate = 8000): Uint8Array {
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
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, "data");
  v.setUint32(40, dataBytes, true);
  // Subtle 440 Hz tone so MediaPlayer decodes real non-zero PCM
  for (let i = 0; i < numSamples; i++) {
    const s = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 4000);
    v.setInt16(44 + i * 2, s, true);
  }
  return new Uint8Array(buf);
}

async function main(): Promise<void> {
  try {
    const wavPath = "/data/user/0/dev.typelith.e2eaudio/cache/lith-tone.wav";
    const following = "/data/user/0/dev.typelith.e2eaudio/cache/lith-next.wav";
    await writeFile(wavPath, makeSilentWav(15));
    await writeFile(following, makeSilentWav(3));

    // Network media: http:// is refused with its reason, https:// reaches the server (it speaks no TLS, so opening fails afterwards).
    const refused: Record<string, string[]> = {};
    for (const url of ["http://127.0.0.1:18081/a.mp3", "https://127.0.0.1:18081/a.mp3"]) {
      await open(url).then(p => p.close(), (e: unknown) => { refused[url.split(":")[0]!] = e instanceof PlatformError ? [e.code, e.message] : [String(e)]; });
    }
    logLine("network " + JSON.stringify(refused));

    const player = await open(wavPath);
    const readStatus = async () => { await using f = player.status(); return (await f[Symbol.asyncIterator]().next()).value!.state; };
    const tracks = player.tracks()[Symbol.asyncIterator]();
    const initial = (await tracks.next()).value;
    const seen: string[] = [];
    const told = (async () => { for await (const now of player.status()) seen.push(now.state); })();
    await player.setNowPlaying({ title: "LithTrackE2E", artist: "LithArtist", album: "LithAlbum" });
    await player.play();
    logLine("playing " + JSON.stringify({ wavPath, connection: player.connection() }));

    // Playback goes on while the host test reads `dumpsys media_session` and pauses it from the system.
    await sleep(8000);

    let badSeek = "";
    try {
      await player.seek(-1);
    } catch (e) {
      badSeek = e instanceof PlatformError ? e.code : String(e);
    }
    await player.seek(1.5);
    await player.pause();
    logLine("paused " + JSON.stringify({ badSeek, seen, status: await readStatus() }));
    await sleep(1500);

    // To the end, which the host test looks up in the media session.
    seen.length = 0;
    const before = await player.progress();
    await player.setNext({ url: following });
    await player.play();
    await player.seek(14);
    const changed = (await tracks.next()).value;
    const after = await player.progress();
    logLine("progress " + JSON.stringify({ initial, before, changed, after, status: await readStatus() }));
    while (seen.at(-1) !== "ended") await sleep(100);
    logLine("ended " + JSON.stringify({ seen }));
    while (!existsSync("/data/local/tmp/lith-audio-inspected")) await sleep(100);

    await player.setNowPlaying(null);
    await player.close();
    await told;

    let afterClose = "";
    try {
      await player.play();
    } catch (e) {
      afterClose = e instanceof PlatformError ? e.code : String(e);
    }
    logLine("closed " + JSON.stringify({ afterClose }));
    logLine("done");
  } catch (e) {
    logLine("error " + (e instanceof Error ? `${e.name}: ${e.message}` : String(e)));
  }
}

void main();

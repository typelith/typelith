// E2E test program for @lapisui/audio/record (isolated RECORD_AUDIO permission).
import { PlatformError, microphonePermission, openPcmStream, record, type Source } from "@lapisui/audio/record";
import { logLine } from "../../../bindgen-android/test-support/log.js";

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** The natural way to write it: the recorder closes on return, the recording stays readable. */
async function recorded(mimeType: string): Promise<Source> {
  await using rec = await record({ mimeType });
  await sleep(900);
  return await rec.stop();
}

async function main(): Promise<void> {
  try {
    const permBefore = await microphonePermission();
    let pcmCode = "";
    try {
      await openPcmStream({ channels: 1, sampleRate: 48000 });
    } catch (e) {
      pcmCode = e instanceof PlatformError ? e.code : String(e);
    }
    logLine("before " + JSON.stringify({ permBefore, pcmCode }));
    for (const mimeType of ["audio/mp4", "audio/3gpp", "audio/ogg"]) {
      const source = await recorded(mimeType);
      const reader = (await source.openStream()).getReader();
      let totalBytes = 0;
      let head = ""; // each container names itself in its first bytes
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (totalBytes === 0) head = String.fromCharCode(...value.slice(0, 8));
        totalBytes += value.byteLength;
      }
      logLine(`recorded ${mimeType} ` + JSON.stringify({ mime: source.mimeType, size: source.size, totalBytes, head }));
    }
    logLine("done");
  } catch (e) {
    logLine("error " + (e instanceof Error ? `${e.name}: ${e.message}` : String(e)));
  }
}

void main();

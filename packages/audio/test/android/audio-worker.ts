// Worker of audio-workers-main.ts: plays audio and claims MediaSession in a second isolate.
import { parentPort, workerData } from "lith:worker";
import { open } from "@lapisui/audio";

async function main(): Promise<void> {
  const player = await open(String(workerData));
  await player.setNowPlaying({ title: "WorkerTrack", artist: "WorkerArtist" });
  await player.play();
  parentPort!.on("message", (msg: unknown) => {
    if (msg === "status") {
      void (async () => {
        await using f = player.status();
        parentPort!.postMessage((await f[Symbol.asyncIterator]().next()).value!.state);
      })();
    }
  });
  parentPort!.postMessage("playing");
}

main().catch((e: unknown) => {
  parentPort!.postMessage("error:" + (e instanceof Error ? e.message : String(e)));
});

import { argv } from "lith:process";
import { View, ref, type Element } from "@lapisui/core";
import { renderNativeTest } from "@lapisui/core/testing";
import { openVideoPlayer, PlatformError, type Source } from "@lapisui/video";
import { showVideo } from "@lapisui/video/preview";
import { checkStream, openStream } from "../stream.js";

const node = ref<Element>();
const app = renderNativeTest(() => View({ style: { width: 192, height: 192 }, ref: node }), { width: 192, height: 192, mode: "vsync" });
const open = (key: string) => openVideoPlayer({ url: argv[2]! + "/clip", headers: { "X-Lapis-Clip": key } }, { muted: true });
// A source of the program: openStream is a method of its class, not a property of the object.
class Clip implements Source {
  readonly name = "clip.mp4";
  readonly mimeType = "video/mp4";
  readonly size = null;
  readonly replay = "once";
  async openStream(): Promise<ReadableStream<Uint8Array>> {
    return (await fetch(argv[2]! + "/clip", { headers: { "X-Lapis-Clip": "allowed", Range: "bytes=0-" } })).body!;
  }
}
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
try {
  await app.frameAsync();
  const player = await open("allowed");
  const hide = showVideo(player, node.value!);
  try {
    if (player.connection()?.encrypted !== false) throw new Error("connection");
    const p = player.presentation();
    if (p.kind !== "texture" || p.width !== 64 || p.height !== 64) throw new Error("presentation");
    await player.play();
    await sleep(400);
    await player.pause();
    if ((await player.status()).state !== "paused") throw new Error("pause");
    app.capture(argv[3]!);
    await app.frameAsync();
    await player.seek(2000);
    await sleep(350);
    if ((await player.progress()).position !== 2) throw new Error("seek");
    app.capture(argv[4]!);
    await app.frameAsync();
    await player.setRate(2);
    await player.play();
    for await (const s of player.changes()) {
      if (s.state === "failed") throw new Error(s.message);
      if (s.state === "ended") break;
    }
  } finally { hide(); await player.close(); }
  const own = await openVideoPlayer(new Clip(), { muted: true });
  try {
    const p = own.presentation();
    if (p.kind !== "texture" || p.width !== 64) throw new Error("a source that is a class");
  } finally { await own.close(); }
  let denied = false;
  try { await (await open("wrong")).close(); }
  catch (e) { denied = e instanceof PlatformError && e.code === "INTERNAL" && e.message.includes("403") && !e.message.includes("wrong"); }
  if (!denied) throw new Error("header check");
  for (const cut of [false, true]) {
    const live = await openStream(argv[2]!, cut, true);
    const unbind = showVideo(live, node.value!);
    try {
      await checkStream(live, cut, cut ? 0 : 31000);
      await app.frameAsync();
      app.capture(argv[cut ? 6 : 5]!);
      await app.frameAsync();
      if (!cut) {
        await live.play();
        for await (const s of live.changes()) {
          if (s.state === "failed") throw new Error(s.message);
          if (s.state === "ended") break;
        }
      }
    } finally { unbind(); await live.close(); }
  }
  console.log("ended");
} finally { app.dispose(); }

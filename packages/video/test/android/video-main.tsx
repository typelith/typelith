import { View, Window, ref, type Element } from "@lapisui/core";
import { openVideoPlayer, PlatformError, type VideoPlayer } from "@lapisui/video";
import { showVideo } from "@lapisui/video/preview";
import { logLine } from "../../../bindgen-android/test-support/log.js";
import { checkStream, openStream } from "../stream.js";

const page = ref<Element>();
const url = "http://127.0.0.1:18087/clip.mp4";
const open = (key: string) => openVideoPlayer({ url, headers: { "X-Lapis-Clip": key } }, { muted: true });
const sleep = () => new Promise<void>(resolve => setTimeout(resolve, 50));
let player: VideoPlayer, hide: () => void;

async function act(key: string) {
  if (key === "v" || key === "c" || key === "b") {
    if (key !== "b") {
      hide();
      await player.close();
      player = await openStream("http://127.0.0.1:18087", key === "c");
      hide = showVideo(player, page.value!);
    }
    if (key === "b") {
      await player.play();
      for await (const s of player.changes()) {
        if (s.state === "failed") throw new Error(s.message);
        if (s.state === "ended") break;
      }
      logLine("stream b " + (await player.status()).state);
    } else logLine("stream " + key + " " + await checkStream(player, key === "c"));
  } else if (key === "h") {
    player = await openVideoPlayer({ url: "http://127.0.0.1:18087/hlg.mp4", headers: { "X-Lapis-Clip": "allowed" } }, { muted: true });
    hide = showVideo(player, page.value!);
    await player.play();
    for await (const status of player.changes()) {
      if (status.state === "failed") throw new Error(status.message);
      if (status.state === "ended") break;
    }
    logLine("hlg " + (await player.status()).state);
  } else if (key === "p") {
    for (const test of ["other", "redirect"]) {
      const target = test === "other" ? "http://localhost:18087/clip.mp4" : "http://127.0.0.1:18087/redirect";
      try { await (await openVideoPlayer(target)).close(); throw new Error("unexpected access"); }
      catch (e) {
        if (!(e instanceof PlatformError)) throw e;
        logLine(test + " " + e.code + " " + e.message);
      }
    }
    player = await open("allowed");
    logLine("connection " + JSON.stringify(player.connection()));
    const p = player.presentation();
    if (p.kind !== "texture") throw new Error(p.kind);
    hide = showVideo(player, page.value!);
    const before = await player.progress();
    await player.play();
    while ((await player.progress()).position < .3) await sleep();
    await player.pause();
    const after = await player.progress();
    logLine("paused " + JSON.stringify({ before, after, state: (await player.status()).state, size: [p.width, p.height] }));
  } else if (key === "s") {
    await player.seek(2000);
    while ((await player.progress()).position < 1.9) await sleep();
    logLine("seek " + (await player.status()).state);
  } else if (key === "r") {
    await player.play();
    for await (const status of player.changes()) {
      if (status.state === "failed") throw new Error(status.message);
      if (status.state === "ended") break;
    }
    logLine("end " + (await player.status()).state);
    await player.close();
    hide();
    try { await player.progress(); } catch (e) { logLine("closed " + (e instanceof PlatformError ? e.code : String(e))); }
    try { await (await open("wrong")).close(); }
    catch (e) {
      if (!(e instanceof PlatformError)) throw e;
      logLine("refused " + e.code + " " + e.message);
      return;
    }
    throw new Error("unexpected access");
  }
}

function App() {
  return <View class="w-full h-full bg-black" tabIndex={0} ref={e => queueMicrotask(() => e.focus())}
    onKeyDown={e => { if (e.ctrlKey) void act(e.key).catch((x: unknown) => logLine("error " + String(x))); }}>
    <View class="w-full h-full" ref={page} />
  </View>;
}

const win = Window.open(() => App(), { clearColor: 0x000000ff });
logLine("ready");
void win.closed.then(() => logLine("closed window"));

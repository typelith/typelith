import { View, Window, ref, type Element } from "@lapisui/core";
import { open as openVideo, PlatformError, type VideoPlayer } from "@lapisui/video";
import { show } from "@lapisui/video/preview";
import { logLine } from "../../../bindgen-android/test-support/log.js";
import { checkStream, openStream } from "../stream.js";

const page = ref<Element>();
const url = "http://127.0.0.1:18087/clip.mp4";
const open = (key: string) => openVideo({ url, headers: { "X-Lapis-Clip": key } }, { muted: true });
const sleep = () => new Promise<void>(resolve => setTimeout(resolve, 50));
let player: VideoPlayer, hide: Disposable;

async function currentStatus(p: VideoPlayer) {
  await using f = p.status();
  return (await f[Symbol.asyncIterator]().next()).value!;
}
async function currentPresentation(p: VideoPlayer) {
  await using f = p.presentation();
  return (await f[Symbol.asyncIterator]().next()).value!;
}

async function act(key: string) {
  if (key === "v" || key === "c" || key === "b") {
    if (key !== "b") {
      hide[Symbol.dispose]();
      await player.close();
      player = await openStream("http://127.0.0.1:18087", key === "c");
      hide = show(player, page.value!);
    }
    if (key === "b") {
      await player.play();
      for await (const s of player.status()) {
        if (s.state === "failed") throw new Error(s.message);
        if (s.state === "ended") break;
      }
      logLine("stream b " + (await currentStatus(player)).state);
    } else logLine("stream " + key + " " + await checkStream(player, key === "c"));
  } else if (key === "h") {
    player = await openVideo({ url: "http://127.0.0.1:18087/hlg.mp4", headers: { "X-Lapis-Clip": "allowed" } }, { muted: true });
    hide = show(player, page.value!);
    await player.play();
    for await (const status of player.status()) {
      if (status.state === "failed") throw new Error(status.message);
      if (status.state === "ended") break;
    }
    logLine("hlg " + (await currentStatus(player)).state);
  } else if (key === "p") {
    for (const test of ["other", "redirect"]) {
      const target = test === "other" ? "http://localhost:18087/clip.mp4" : "http://127.0.0.1:18087/redirect";
      try { await (await openVideo(target)).close(); throw new Error("unexpected access"); }
      catch (e) {
        if (!(e instanceof PlatformError)) throw e;
        logLine(test + " " + e.code + " " + e.message);
      }
    }
    player = await open("allowed");
    logLine("connection " + JSON.stringify(player.connection()));
    const p = await currentPresentation(player);
    if (p.kind !== "texture") throw new Error(p.kind);
    hide = show(player, page.value!);
    const before = await player.progress();
    await player.play();
    while ((await player.progress()).position < .3) await sleep();
    await player.pause();
    const after = await player.progress();
    logLine("paused " + JSON.stringify({ before, after, state: (await currentStatus(player)).state, size: [p.width, p.height] }));
  } else if (key === "s") {
    await player.seek(2);
    while ((await player.progress()).position < 1.9) await sleep();
    logLine("seek " + (await currentStatus(player)).state);
  } else if (key === "r") {
    await player.play();
    for await (const status of player.status()) {
      if (status.state === "failed") throw new Error(status.message);
      if (status.state === "ended") break;
    }
    logLine("end " + (await currentStatus(player)).state);
    await player.close();
    hide[Symbol.dispose]();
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

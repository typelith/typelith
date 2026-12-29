import { openVideoPlayer, PlatformError, type VideoPlayer } from "@lapisui/video";

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function openStream(base: string, cut: boolean, muted = false) {
  return openVideoPlayer({ url: base + (cut ? "/cut" : "/live?start=90"), headers: { "X-Lapis-Clip": "allowed" } }, { muted });
}

export async function checkStream(player: VideoPlayer, cut: boolean, pauseMs = 0) {
  const initial = player.presentation(), start = await player.progress();
  if (initial.kind !== "texture" || start.duration !== null || start.position > .15 || start.position < 0)
    throw new Error("stream start " + JSON.stringify(start));
  await player.play();
  try { await player.seek(1000); throw new Error("stream accepted seek"); }
  catch (e) {
    if (!(e instanceof PlatformError) || e.code !== "UNSUPPORTED_OPTION" || !e.message.includes("stream")) throw e;
  }
  if ((await player.status()).state !== "playing") throw new Error("seek stopped playback");
  if (cut) {
    await sleep(500);
    await player.pause();
    await sleep(3200); // server has closed the socket, resume if the player has yet to read the cut
    if ((await player.status()).state === "paused") await player.play();
  }
  if (pauseMs) {
    await sleep(350);
    await player.pause();
    const at = (await player.progress()).position;
    await sleep(pauseMs);
    if (!(at > 0 && at < 1) || (await player.status()).state !== "paused" || (await player.progress()).position !== at)
      throw new Error("stream pause " + at);
    await player.play();
  }
  for await (const s of player.changes()) if (s.state === "ended" || s.state === "failed") break;
  const state = await player.status(), p = player.presentation(), end = await player.progress();
  if (p.kind !== "texture" || p.id !== initial.id || p.width !== 64 || p.height !== 64 || end.duration !== null ||
      state.state !== (cut ? "failed" : "ended") || (!cut && !(end.position > 3.7 && end.position < 4.6)))
    throw new Error("stream finish " + JSON.stringify({ state, p, end }));
  if (state.state === "failed") {
    if (state.code !== "INTERNAL") throw new Error(state.message);
    try { await player.play(); throw new Error("replayed failed stream"); }
    catch (e) { if (!(e instanceof PlatformError) || e.code !== state.code) throw e; }
    if ((await player.status()).state !== "failed") throw new Error("lost failure");
  }
  return state.state;
}

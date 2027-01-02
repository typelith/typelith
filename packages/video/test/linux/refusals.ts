import { argv } from "lith:process";
import { open as openAudio } from "@lapisui/audio";
import { open as openVideo, PlatformError } from "@lapisui/video";
import type { UnsupportedMedia } from "@lapisui/capability-types";

const dir = argv[2]! + "/";
const video = (mode: string) => openVideo(dir + mode, { muted: true });
async function refused(work: Promise<unknown>, message: string): Promise<UnsupportedMedia> {
  try { await work; }
  catch (e) {
    if (e instanceof PlatformError && e.code === "UNSUPPORTED_OPTION" && e.message === message && e.unsupportedMedia)
      return e.unsupportedMedia;
    throw e;
  }
  throw new Error("expected " + message);
}
const unknown = await refused(openAudio(dir + "U"), "unknown media container");
if (unknown.reason !== "container" || unknown.container || unknown.transfer || unknown.width) throw new Error("container");
const av1 = await refused(video("X"), "the video codec av1 is not supported");
if (av1.reason !== "video-codec" || av1.videoCodec !== "av1" || av1.width !== 2 || av1.height !== 2
    || av1.audioCodec !== "aac" || av1.container !== "matroska,webm" || av1.transfer !== undefined) throw new Error("AV1");
const large = await refused(video("W"), "video picture 4096x2 is too large");
if (large.reason !== "size" || large.width !== 4096 || large.height !== 2 || large.transfer !== "hlg") throw new Error("size");
const audio = await openAudio(dir + "Z");
try {
  const next = await refused(audio.setNext(dir + "A"), "the audio codec x is not supported");
  await using st = audio.status();
  const now = (await st[Symbol.asyncIterator]().next()).value;
  if (next.reason !== "audio-codec" || next.audioCodec !== "x" || next.videoCodec !== "h264"
      || now?.state !== "paused") throw new Error("next");
} finally { await audio.close(); }

const message = "HDR (PQ) video is not supported";
function checkPQ(m?: UnsupportedMedia) {
  if (m?.reason !== "transfer" || m.transfer !== "pq" || m.videoCodec !== "h264" || m.audioCodec !== "aac"
      || m.width !== 2 || m.height !== 2 || m.container !== "matroska,webm") throw new Error("PQ");
}
checkPQ(await refused(video("P"), message));
const player = await video("Q");
try {
  const feed = player.status();
  await player.play();
  let seen = false;
  for await (const event of feed) {
    if (event.state !== "failed") continue;
    if (event.code !== "UNSUPPORTED_OPTION" || event.message !== message) throw new Error("status feed");
    checkPQ(event.unsupportedMedia);
    seen = true;
    break;
  }
  await using latestSt = player.status();
  const status = (await latestSt[Symbol.asyncIterator]().next()).value!;
  if (!seen || status.state !== "failed" || status.code !== "UNSUPPORTED_OPTION" || status.message !== message)
    throw new Error("status");
  checkPQ(status.unsupportedMedia);
  checkPQ(await refused(player.play(), message));
} finally { await player.close(); }
console.log("refusals checked");

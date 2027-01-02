import type * as Contract from "../contract.d.ts";
import { mediaRequest, PlatformError, unsupported, webError } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";
import { connectionOf, progressOf, statusChanges } from "@lapisui/capability-types/playback-web";
import { registerPresentation } from "./lifetime.js";

export const open: typeof Contract.open = async (source, options = {}) => {
  const doc = globalThis.document ?? unsupported();
  if (source && typeof source !== "string" && "openStream" in source) throw new PlatformError("UNSUPPORTED_OPTION");
  const { url, headers } = mediaRequest(source);
  if (headers.size) throw new PlatformError("UNSUPPORTED_OPTION", "Web video cannot send request headers");
  const video = doc.createElement("video");
  video.playsInline = true;
  video.muted = options.muted ?? false;
  video.src = url;
  const events = new AbortController();
  function check() {
    if (events.signal.aborted) throw new PlatformError("HARDWARE_UNAVAILABLE");
  }
  function currentPresentation(): Contract.VideoPresentation {
    check();
    return { kind: "web", element: video, pictureInPicture: doc.pictureInPictureElement === video };
  }
  async function run(action: () => Promise<unknown> | void) {
    check();
    try { await action(); } catch (e) { throw webError(e); }
  }
  async function close() {
    if (events.signal.aborted) return;
    events.abort();
    try {
      if (doc.pictureInPictureElement === video) await doc.exitPictureInPicture();
    } catch (e) { throw webError(e); }
    finally {
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.remove();
    }
  }
  if (options.autoplay) {
    try { await run(() => video.play()); }
    catch (e) { await close(); throw e; }
  }
  return registerPresentation({
    close, [Symbol.asyncDispose]: close,
    presentation(opts) {
      return latest<Contract.VideoPresentation>(async (emit, signal, end) => {
        const now = currentPresentation();
        const notify = () => { if (!signal.aborted && !events.signal.aborted) emit(currentPresentation()); };
        events.signal.addEventListener("abort", end, { once: true, signal });
        for (const name of ["enterpictureinpicture", "leavepictureinpicture"]) video.addEventListener(name, notify, { signal });
        emit(now);
      }, opts?.signal);
    },
    play: () => run(() => video.play()),
    pause: () => run(() => video.pause()),
    seek: seconds => run(() => {
      if (!Number.isFinite(seconds) || seconds < 0) throw new PlatformError("UNSUPPORTED_OPTION");
      video.currentTime = seconds;
    }),
    setRate: rate => run(() => { video.playbackRate = rate; }),
    status: opts => statusChanges(video, events.signal, opts?.signal),
    connection() { check(); return connectionOf(video); },
    async progress() { check(); return progressOf(video); },
    enterPictureInPicture: () => run(() => {
      if (!doc.pictureInPictureEnabled || !video.requestPictureInPicture) throw new PlatformError("UNSUPPORTED_OPTION");
      return video.requestPictureInPicture();
    }),
    exitPictureInPicture: () => run(() => {
      return doc.pictureInPictureElement === video ? doc.exitPictureInPicture() : undefined;
    }),
  }, currentPresentation);
};

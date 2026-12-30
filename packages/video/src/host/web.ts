import type * as Contract from "../contract.d.ts";
import { mediaRequest, PlatformError, unsupported, webError } from "@lapisui/capability-types";
import { connectionOf, progressOf, statusChanges, statusOf } from "@lapisui/capability-types/playback-web";

export const openVideoPlayer: typeof Contract.openVideoPlayer = async (source, options = {}) => {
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
  function presentation(): Contract.VideoPresentation {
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
  return {
    presentation, close, [Symbol.asyncDispose]: close,
    onPresentationChange(listener) {
      check();
      const notify = () => listener(presentation());
      const names = ["enterpictureinpicture", "leavepictureinpicture"];
      for (const name of names) video.addEventListener(name, notify, { signal: events.signal });
      async function unsubscribe() {
        for (const name of names) video.removeEventListener(name, notify);
      }
      return { close: unsubscribe, [Symbol.asyncDispose]: unsubscribe };
    },
    play: () => run(() => video.play()),
    pause: () => run(() => video.pause()),
    seek: ms => run(() => { video.currentTime = ms / 1000; }),
    setRate: rate => run(() => { video.playbackRate = rate; }),
    async status() { check(); return statusOf(video); },
    connection() { check(); return connectionOf(video); },
    async progress() { check(); return progressOf(video); },
    changes() { check(); return statusChanges(video, events.signal); },
    enterPictureInPicture: () => run(() => {
      if (!doc.pictureInPictureEnabled || !video.requestPictureInPicture) throw new PlatformError("UNSUPPORTED_OPTION");
      return video.requestPictureInPicture();
    }),
    exitPictureInPicture: () => run(() => {
      return doc.pictureInPictureElement === video ? doc.exitPictureInPicture() : undefined;
    }),
  };
};

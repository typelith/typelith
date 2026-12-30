import type * as Contract from "../contract.d.ts";
import { owned } from "./lifetime.js";
import { mediaRequest, PlatformError, type MediaRequest, type Source } from "@lapisui/capability-types";
import { androidPlayer, parseError } from "@lapisui/audio/android-runtime";
import { installFrames } from "@lapisui/camera/android-frames";
import { createAndroidBinding } from "@typelith/bindgen-android";
import { writeStream, unlink } from "lith:fs";
import { JNI_TABLE } from "../gen/android.jni.gen.js";
import { LapisVideo, installTransport } from "../gen/android.gen.js";

const install = createAndroidBinding(JNI_TABLE, installTransport);

export const openVideoPlayer: typeof Contract.openVideoPlayer = async (source, options = {}) => {
  install();
  if (!installFrames()) throw new PlatformError("INTERNAL", "missing video frame sink");
  let path: string | undefined;
  let id: number;
  try {
    if (source && typeof source !== "string" && typeof (source as { openStream?: unknown }).openStream === "function") {
      path = LapisVideo.temporary();
      if (!path) throw new PlatformError("INTERNAL", "cannot stage video");
      // MediaPlayer needs random access. Spool once to a private cache file.
      await (await (source as Source).openStream()).pipeTo(writeStream(path));
      source = path;
    }
    const { url, headers } = mediaRequest(source as string | MediaRequest);
    id = await new Promise<number>((resolve, reject) => {
      LapisVideo.open(url, headers, options.muted ?? false, (made, code, message) => {
        if (code || made <= 0) reject(parseError(`${code ?? "INTERNAL"}:${message ?? "cannot open video"}`));
        else resolve(made);
      });
    });
  } catch (e) {
    if (path) await unlink(path);
    throw e;
  }
  const player = androidPlayer(id);
  const listeners = new Set<(value: Contract.VideoPresentation) => void>();
  function check() {
    if (!id) throw new PlatformError("HARDWARE_UNAVAILABLE", "video player is closed");
  }
  async function close() {
    if (!id) return;
    id = 0;
    listeners.clear();
    try { await player.close(); } finally { if (path) await unlink(path); }
  }
  function presentation(): Contract.VideoPresentation {
    check();
    const texture = LapisVideo.texture(id);
    if (!texture) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const [slot, width, height] = texture;
    return { kind: "texture", slot: "ExternalTextureSlot", id: String(slot), generation: id, width: width!, height: height! };
  }
  try {
    LapisVideo.watchSize(id, () => {
      if (listeners.size) {
        const value = presentation();
        for (const listener of listeners) listener(value);
      }
    });
    if (options.autoplay) await player.play();
  } catch (e) { await close(); throw e; }
  return owned({
    close, [Symbol.asyncDispose]: close,
    play: () => player.play(),
    pause: () => player.pause(),
    seek: ms => player.seek(ms / 1000),
    status: () => player.status(),
    connection: () => player.connection(),
    changes: () => player.changes(),
    async progress() {
      const { position, duration, buffered } = await player.progress();
      return { position, duration, buffered };
    },
    async setRate(rate) {
      check();
      if (!Number.isFinite(rate) || rate <= 0) throw new PlatformError("UNSUPPORTED_OPTION");
      const error = LapisVideo.setRate(id, rate);
      if (error) throw parseError(error);
    },
    presentation,
    onPresentationChange(listener) {
      check();
      listeners.add(listener);
      const unsubscribe = async () => { listeners.delete(listener); };
      return { close: unsubscribe, [Symbol.asyncDispose]: unsubscribe };
    },
    async enterPictureInPicture() { check(); throw new PlatformError("NOT_IMPLEMENTED", "picture in picture"); },
    async exitPictureInPicture() { check(); throw new PlatformError("NOT_IMPLEMENTED", "picture in picture"); },
  }, close);
};

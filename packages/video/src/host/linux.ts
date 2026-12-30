import type * as Contract from "../contract.d.ts";
import { owned } from "./lifetime.js";
import { linuxPlayer } from "@lapisui/audio/linux-runtime";
import { unsupported } from "@lapisui/capability-types";

export const openVideoPlayer: typeof Contract.openVideoPlayer = async (source, options = {}) => {
  const { player, snapshot, rate } = await linuxPlayer(source, true, options.muted ?? false);
  if (options.autoplay) {
    try { await player.play(); } catch (e) { await player.close(); throw e; }
  }
  const close = () => player.close();
  return owned({
    close, [Symbol.asyncDispose]: close, connection: () => player.connection(),
    play: () => player.play(), pause: () => player.pause(), status: () => player.status(), changes: () => player.changes(),
    seek: ms => player.seek(ms / 1000), setRate: rate,
    async progress() {
      const { position, duration, buffered } = await player.progress();
      return { position, duration, buffered };
    },
    presentation() {
      const s = snapshot();
      return { kind: "texture", slot: "ExternalTextureSlot", id: String(s[5]), generation: s[5]!, width: s[6]!, height: s[7]! };
    },
    onPresentationChange() {
      snapshot(); // One immutable presentation for the lifetime of this decoder.
      const close = async () => {};
      return { close, [Symbol.asyncDispose]: close };
    },
    async enterPictureInPicture() { snapshot(); unsupported(); },
    async exitPictureInPicture() { snapshot(); unsupported(); },
  }, close);
};

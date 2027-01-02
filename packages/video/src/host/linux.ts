import type * as Contract from "../contract.d.ts";
import { owned } from "./lifetime.js";
import { linuxPlayer } from "@lapisui/audio/linux-runtime";
import { unsupported } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";

export const open: typeof Contract.open = async (source, options = {}) => {
  const { player, snapshot, rate } = await linuxPlayer(source, true, options.muted ?? false);
  const openSignal = new AbortController();
  if (options.autoplay) {
    try { await player.play(); } catch (e) { await player.close(); throw e; }
  }
  const close = async () => {
    openSignal.abort();
    await player.close();
  };
  function currentPresentation(): Contract.VideoPresentation {
    const s = snapshot();
    return { kind: "texture", slot: "ExternalTextureSlot", id: String(s[5]), generation: s[5]!, width: s[6]!, height: s[7]! };
  }
  return owned({
    close, [Symbol.asyncDispose]: close, connection: () => player.connection(),
    play: () => player.play(), pause: () => player.pause(), status: opts => player.status(opts),
    seek: seconds => player.seek(seconds), setRate: rate,
    async progress() {
      const { position, duration, buffered } = await player.progress();
      return { position, duration, buffered };
    },
    presentation(opts) {
      return latest<Contract.VideoPresentation>(async (emit, signal, end) => {
        const now = currentPresentation(); // One immutable presentation for the lifetime of this decoder.
        openSignal.signal.addEventListener("abort", end, { once: true, signal });
        emit(now);
      }, opts?.signal);
    },
    async enterPictureInPicture() { snapshot(); unsupported(); },
    async exitPictureInPicture() { snapshot(); unsupported(); },
  }, close, currentPresentation);
};

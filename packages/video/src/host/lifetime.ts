import { unsupported } from "@lapisui/capability-types";
import type { VideoPlayer, VideoPresentation } from "../contract.d.ts";

// The native status watch can outlive the public handle. release must not hold that handle.
const cleanup = new FinalizationRegistry<() => Promise<void>>(release => { void release().catch(() => {}); });
const presentations = new WeakMap<VideoPlayer, () => VideoPresentation>();

export function registerPresentation(player: VideoPlayer, read: () => VideoPresentation): VideoPlayer {
  presentations.set(player, read);
  return player;
}

export function readPresentation(player: VideoPlayer): VideoPresentation {
  const read = presentations.get(player);
  if (!read) unsupported();
  return read();
}

export function owned(player: VideoPlayer, release: () => Promise<void>, read: () => VideoPresentation): VideoPlayer {
  cleanup.register(player, release, release);
  const close = async () => {
    cleanup.unregister(release);
    await release();
  };
  player.close = close;
  player[Symbol.asyncDispose] = close;
  return registerPresentation(player, read);
}

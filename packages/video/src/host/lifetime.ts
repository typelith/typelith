import type { VideoPlayer } from "../contract.d.ts";

// The native status watch can outlive the public handle. release must not hold that handle.
const cleanup = new FinalizationRegistry<() => Promise<void>>(release => { void release().catch(() => {}); });
export function owned(player: VideoPlayer, release: () => Promise<void>): VideoPlayer {
  cleanup.register(player, release, release);
  const close = async () => {
    cleanup.unregister(release);
    await release();
  };
  player.close = close;
  player[Symbol.asyncDispose] = close;
  return player;
}

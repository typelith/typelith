import type * as Contract from "../contract.d.ts";
import { mediaRequest, PlatformError, unsupported, webError, type MediaRequest, type PlaybackStatus } from "@lapisui/capability-types";
import { latest, queued, queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { connectionOf, progressOf, statusOf } from "@lapisui/capability-types/playback-web";

let owner: (() => void) | undefined;

function element(source: string | MediaRequest) {
  const { url, headers } = mediaRequest(source);
  if (headers.size) throw new PlatformError("UNSUPPORTED_OPTION", "Web audio cannot send request headers. Use a cookie.");
  if (!globalThis.Audio) unsupported();
  try { return new Audio(url); } catch (error) { throw webError(error); }
}

function release(audio: HTMLAudioElement) {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

export const open: typeof Contract.open = async source => {
  const open = new AbortController(), events = new EventTarget();
  const readers = new Set<(command: Contract.PlaybackCommand) => void>();
  const session = globalThis.navigator?.mediaSession;
  let artwork: string | undefined;
  let audio = element(source), track = 0;
  let waiting: "playing" | "paused" | undefined;
  let next: { media: HTMLAudioElement; stage: "preparing" | "ready" | "retry" | "retrying"; reject(error: PlatformError): void } | undefined;
  let failure: PlatformError | undefined;
  function check() {
    if (open.signal.aborted) throw new PlatformError("HARDWARE_UNAVAILABLE");
  }
  function buttons(enabled = readers.size > 0) {
    if (owner !== clearSession) return;
    for (const command of ["next", "previous"] as const) {
      try {
        session?.setActionHandler?.(command === "next" ? "nexttrack" : "previoustrack",
          enabled ? () => { for (const push of readers) push(command); } : null);
      } catch { /* Some browsers implement only a subset of the actions. */ }
    }
  }
  function clearMetadata() {
    if (!session || owner !== clearSession) return;
    session.metadata = null;
    if (artwork) URL.revokeObjectURL(artwork);
    artwork = undefined;
  }
  function clearSession() {
    if (owner !== clearSession) return;
    clearMetadata();
    buttons(false);
    owner = undefined;
  }
  function status(): PlaybackStatus {
    if (failure) return { state: "failed", code: failure.code, message: failure.message };
    if (waiting) return { state: waiting };
    return statusOf(audio);
  }
  function tell() { events.dispatchEvent(new Event("status")); }
  function forget(error: PlatformError) {
    if (!next) return;
    const old = next;
    next = undefined;
    if (old.stage === "preparing") old.reject(error);
    release(old.media);
  }
  function advance() {
    if (waiting !== "playing" || !next) return;
    if (next.stage === "retry") {
      next.stage = "retrying";
      next.media.load();
      return;
    }
    if (next.stage !== "ready") return;
    const old = audio, current = next.media;
    audio = current;
    next = undefined;
    waiting = undefined;
    release(old);
    clearMetadata();
    track++;
    events.dispatchEvent(new Event("track"));
    void start(current);
  }
  async function start(current: HTMLAudioElement) {
    try { await current.play(); }
    catch (error) {
      if (current !== audio || open.signal.aborted) return;
      if (current.paused && error instanceof Error && error.name === "AbortError") return;
      failure = webError(error);
      forget(failure);
      tell();
    }
  }
  function listen(media: HTMLAudioElement) {
    // A discarded element owns its listeners. No callbacks from it may change the new track.
    const changed = (event: Event) => {
      if (open.signal.aborted) return;
      if (next?.media === media && event.type === "error") {
        if (next.stage === "retry") return;
        if (next.stage === "ready") {
          next.stage = "retry";
          return;
        }
        if (next.stage === "retrying") failure = new PlatformError("INTERNAL", "next track failed");
        forget(new PlatformError("INTERNAL", "cannot prepare next track"));
        waiting = undefined;
        tell();
      }
      if (media !== audio) return;
      if (media.error) {
        waiting = undefined;
        forget(new PlatformError("INTERNAL", "playback failed"));
      } else if (media.ended && next && (event.type === "pause" || event.type === "ended")) {
        waiting ??= "playing"; // Browsers can send pause before ended.
        if (event.type === "ended") advance();
      }
      tell();
    };
    for (const event of ["play", "pause", "ended", "seeked", "error"]) media.addEventListener(event, changed);
  }
  listen(audio);
  async function close() {
    if (open.signal.aborted) return;
    open.abort();
    readers.clear();
    forget(new PlatformError("HARDWARE_UNAVAILABLE"));
    release(audio);
    clearSession();
  }
  return {
    close, [Symbol.asyncDispose]: close,
    async play() {
      check();
      if (failure) throw failure;
      if (waiting) { waiting = "playing"; advance(); tell(); return; }
      try { await audio.play(); } catch (error) { throw webError(error); }
    },
    async pause() {
      check();
      if (waiting) { waiting = "paused"; tell(); }
      audio.pause();
    },
    async seek(seconds) {
      check();
      if (!Number.isFinite(seconds) || seconds < 0) throw new PlatformError("UNSUPPORTED_OPTION");
      try {
        audio.currentTime = seconds;
        const resume = waiting === "playing";
        waiting = undefined;
        if (resume) await audio.play();
      } catch (error) { throw webError(error); }
    },
    connection() { check(); return connectionOf(audio); },
    async progress() {
      check();
      return { ...progressOf(audio), track };
    },
    async setNext(source) {
      check();
      if (failure) throw failure;
      if (audio.error) throw new PlatformError("INTERNAL", "playback failed");
      const media = source === null ? null : element(source);
      forget(new PlatformError("USER_CANCELLED"));
      if (!media) { waiting = undefined; tell(); return; }
      listen(media);
      media.preload = "auto";
      return new Promise<void>((resolve, reject) => {
        next = { media, stage: "preparing", reject };
        media.addEventListener("canplay", () => {
          if (next?.media !== media || next.stage === "retry" || next.stage === "ready") return;
          next.stage = "ready";
          resolve();
          advance();
        });
      });
    },
    tracks(options) {
      return latest<number>(async (emit, signal, end) => {
        check();
        open.signal.addEventListener("abort", end, { once: true, signal });
        events.addEventListener("track", () => emit(track), { signal });
        emit(track);
      }, options?.signal);
    },
    commands(options) {
      if (open.signal.aborted) return queued<Contract.PlaybackCommand>(async () => { check(); }, options?.signal);
      const push = (command: Contract.PlaybackCommand) => { feed.push(command); };
      const closeFeed = () => { void feed.close(); };
      const feed: EventFeed<Contract.PlaybackCommand> = queuedFeed(() => {
        open.signal.removeEventListener("abort", closeFeed);
        readers.delete(push);
        buttons();
      }, { discardOnClose: true, signal: options?.signal });
      if (!feed.closed) {
        readers.add(push);
        buttons();
        open.signal.addEventListener("abort", closeFeed, { once: true });
      }
      return feed;
    },
    async setNowPlaying(metadata) {
      check();
      if (!session || !globalThis.MediaMetadata) return;
      if (!metadata) { clearSession(); return; }
      const { artwork: bytes, ...text } = metadata;
      const url = bytes && URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
      try {
        const info = new MediaMetadata(url ? { ...text, artwork: [{ src: url }] } : text);
        owner?.();
        session.metadata = info;
        artwork = url;
        owner = clearSession;
        buttons();
      } catch (error) {
        if (url) URL.revokeObjectURL(url);
        throw webError(error);
      }
    },
    status(options) {
      return latest<PlaybackStatus>(async (emit, signal, end) => {
        check();
        let last: string | undefined;
        const update = () => {
          const now = status();
          if (now.state !== last) { last = now.state; emit(now); }
        };
        open.signal.addEventListener("abort", end, { once: true, signal });
        events.addEventListener("status", update, { signal });
        update();
      }, options?.signal);
    },
  };
};

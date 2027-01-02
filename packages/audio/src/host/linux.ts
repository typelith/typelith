import { Av } from "lith:native:av";
import { mediaRequest, PlatformError, type MediaRequest, type Source, type PlaybackStatus } from "@lapisui/capability-types";
import { latest, queued, queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
import type { AudioPlayer, PlaybackCommand } from "../contract.d.ts";
import { Session } from "./mpris.js";
import { parseError, statusOf } from "./playback.js";

function request(source: string | MediaRequest) {
  const { url, headers } = mediaRequest(source);
  const fields: string[] = [];
  for (const [name, value] of headers) fields.push(name, value);
  return { url, fields };
}
async function pump(av: Av, source: Source, signal: AbortSignal, generation = 0) {
  try {
    const reader = (await source.openStream({ signal })).getReader();
    const stop = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", stop, { once: true });
    try {
      while (!signal.aborted) {
        const part = await reader.read();
        if (part.done) { await Av.push(av, generation, new Uint8Array(), false); return; }
        for (let i = 0; i < part.value.length; i += 65536)
          if (!await Av.push(av, generation, part.value.subarray(i, i + 65536), false)) return;
      }
    } finally { signal.removeEventListener("abort", stop); stop(); reader.releaseLock(); }
  } catch { if (!signal.aborted) await Av.push(av, generation, new Uint8Array(), true); }
}

export async function linuxPlayer(source: string | MediaRequest | Source, video: boolean, muted: boolean) {
  const open = new AbortController();
  let av: Av, activeSource = new AbortController(), reopening = false;
  let stream: Source | undefined;
  if (typeof source !== "string" && "openStream" in source) {
    stream = source;
    av = await Av.start("", [], video, muted);
    void pump(av, stream, activeSource.signal);
  } else {
    const req = request(source);
    av = await Av.start(req.url, req.fields, video, muted);
  }
  const statuses = new Set<(s: PlaybackStatus) => void>(), numbers = new Set<(n: number) => void>();
  const commands = new Set<(c: PlaybackCommand) => void>();
  const session = new Session();
  function check() {
    if (open.signal.aborted) throw new PlatformError("HARDWARE_UNAVAILABLE", "player closed");
  }
  function snapshot() { check(); return av.snapshot(); }
  function status(): PlaybackStatus {
    check();
    return statusOf(av.state());
  }
  async function act(name: string, value = 0, url = "", fields: string[] = []) {
    check();
    let replay = false;
    if (name === "play" && !reopening && av.state() === "ended" && stream?.replay === "reopen") {
      replay = true;
      reopening = true;
      activeSource.abort();
      activeSource = new AbortController();
      void pump(av, stream, activeSource.signal, av.resetSource());
    }
    try {
      const problem = await Av.command(av, name, value, url, fields);
      if (problem) throw parseError(problem);
    } finally { if (replay) reopening = false; }
  }
  async function watch() {
    let last = "", track = -1;
    while (!open.signal.aborted) {
      const revision = av.revision(), s = status(), n = snapshot()[3]!;
      if (s.state !== last) for (const f of statuses) f(s);
      if (n !== track) {
        session.advance(n);
        for (const f of numbers) f(n);
      }
      last = s.state;
      track = n;
      if (!await Av.changed(av, revision)) break;
    }
  }
  async function close() {
    if (!open.signal.aborted) {
      av.cancel();
      open.abort();
      activeSource.abort();
      statuses.clear();
      numbers.clear();
      commands.clear();
      await session.close();
    }
    await Av.closed(av);
  }
  try {
    while (av.state() === "opening") if (!await Av.changed(av, 0)) break;
    const state = av.state();
    if (state.includes(":")) throw parseError(state);
    void watch();
    await session.start(act, key => { for (const f of commands) f(key); }, snapshot, () => av.state());
  } catch (e) { await close(); throw e; }

  const player: AudioPlayer = {
    close, [Symbol.asyncDispose]: close,
    connection() {
      const protocol = snapshot()[4]!;
      return protocol < 0 ? null : { encrypted: protocol === 1 };
    },
    play: () => act("play"), pause: () => act("pause"),
    async seek(seconds) {
      check();
      if (!Number.isFinite(seconds) || seconds < 0) throw new PlatformError("UNSUPPORTED_OPTION");
      await act("seek", seconds);
    },
    async progress() {
      const [position, duration, buffered, track] = snapshot();
      return { position: position!, duration: duration! < 0 ? null : duration!, buffered: buffered!, track: track! };
    },
    async setNext(next) {
      check();
      if (next === null) return act("next");
      const r = request(next);
      await act("next", 0, r.url, r.fields);
    },
    async setNowPlaying(info) { session.advance(snapshot()[3]!); await session.set(info); },
    status(options) {
      return latest<PlaybackStatus>(async (emit, signal, end) => {
        const now = status();
        const cb = (s: PlaybackStatus) => { if (!signal.aborted) emit(s); };
        statuses.add(cb);
        open.signal.addEventListener("abort", end, { once: true, signal });
        signal.addEventListener("abort", () => { statuses.delete(cb); }, { once: true });
        emit(now);
      }, options?.signal);
    },
    tracks(options) {
      return latest<number>(async (emit, signal, end) => {
        const now = snapshot()[3]!;
        const cb = (n: number) => { if (!signal.aborted) emit(n); };
        numbers.add(cb);
        open.signal.addEventListener("abort", end, { once: true, signal });
        signal.addEventListener("abort", () => { numbers.delete(cb); }, { once: true });
        emit(now);
      }, options?.signal);
    },
    commands(options) {
      if (open.signal.aborted) return queued<PlaybackCommand>(async () => { check(); }, options?.signal);
      const cb = (c: PlaybackCommand) => { feed.push(c); };
      const closeFeed = () => { void feed.close(); };
      const feed: EventFeed<PlaybackCommand> = queuedFeed(() => {
        open.signal.removeEventListener("abort", closeFeed);
        commands.delete(cb);
      }, { discardOnClose: true, signal: options?.signal });
      if (!feed.closed) {
        commands.add(cb);
        open.signal.addEventListener("abort", closeFeed, { once: true });
      }
      return feed;
    },
  };
  return { player, snapshot, rate: (r: number) => act("rate", r) };
}
export async function open(source: string | MediaRequest): Promise<AudioPlayer> {
  return (await linuxPlayer(source, false, false)).player;
}

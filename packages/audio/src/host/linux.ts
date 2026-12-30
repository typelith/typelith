import { Av } from "lith:native:av";
import { mediaRequest, PlatformError, type MediaRequest, type Source, type PlaybackStatus } from "@lapisui/capability-types";
import { latestFeed, queuedFeed, type EventFeed } from "@lapisui/capability-types/feed";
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
  const statuses = new Set<EventFeed<PlaybackStatus>>(), numbers = new Set<EventFeed<number>>();
  const commands = new Set<EventFeed<PlaybackCommand>>();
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
      if (s.state !== last) for (const f of statuses) f.push(s);
      if (n !== track) {
        session.advance(n);
        for (const f of numbers) f.push(n);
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
      for (const f of statuses) void f.close();
      for (const f of numbers) void f.close();
      for (const f of commands) void f.close();
      await session.close();
    }
    await Av.closed(av);
  }
  try {
    while (av.state() === "opening") if (!await Av.changed(av, 0)) break;
    const state = av.state();
    if (state.includes(":")) throw parseError(state);
    void watch();
    await session.start(act, key => { for (const f of commands) f.push(key); }, snapshot, () => av.state());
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
    async status() { return status(); },
    async setNext(next) {
      check();
      if (next === null) return act("next");
      const r = request(next);
      await act("next", 0, r.url, r.fields);
    },
    async setNowPlaying(info) { session.advance(snapshot()[3]!); await session.set(info); },
    changes() {
      check();
      const feed: EventFeed<PlaybackStatus> = latestFeed(() => { statuses.delete(feed); });
      statuses.add(feed);
      feed.push(status());
      return feed;
    },
    tracks() {
      check();
      const feed: EventFeed<number> = latestFeed(() => { numbers.delete(feed); });
      numbers.add(feed);
      feed.push(snapshot()[3]!);
      return feed;
    },
    commands() {
      check();
      const feed: EventFeed<PlaybackCommand> = queuedFeed(() => { commands.delete(feed); }, { discardOnClose: true });
      commands.add(feed);
      return feed;
    },
  };
  return { player, snapshot, rate: (r: number) => act("rate", r) };
}
export async function openAudioPlayer(source: string | MediaRequest): Promise<AudioPlayer> {
  return (await linuxPlayer(source, false, false)).player;
}

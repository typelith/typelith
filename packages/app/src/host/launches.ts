import type * as Contract from "../contract.d.ts";
import type { Bytes, Feed, Lease, OwnedSource } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { existsSync, statSync, file } from "lith:fs";
import { basename } from "lith:path";
import { cwd } from "lith:process";
import { activationArgs } from "./instance.js";
import { launchTargets } from "./linux-map.js";

interface Document { path: string; size: number }

function sourceOf({ path, size }: Document): OwnedSource & Lease {
  const f = file(path);
  const life = new AbortController();
  const close = async (): Promise<void> => { life.abort(); };
  return {
    name: basename(path), mimeType: f.type === "" ? "application/octet-stream" : f.type, size, replay: "reopen",
    async openStream(opts) {
      const signal = opts?.signal ? AbortSignal.any([life.signal, opts.signal]) : life.signal;
      signal.throwIfAborted();
      return f.stream().pipeThrough(new TransformStream<Bytes, Bytes>(), { signal });
    },
    close, [Symbol.asyncDispose]: close,
  };
}

/** Closing one delivery must leave a replay or a second consumer's streams usable. */
function selectionOf(documents: Document[]): Contract.OpenItemSelection {
  const files = documents.map(sourceOf);
  const close = async (): Promise<void> => { await Promise.all(files.map(f => f.close())); };
  return { files, close, [Symbol.asyncDispose]: close };
}

/** Subscribe and drain the platform queue before deciding what is live. */
export type WatchLaunches = (fail: (error: unknown) => void) => Lease;

/** What launches brought, for every consumer until it acknowledges it. */
class Inbox<T> {
  private readonly items: { readonly value: T; readonly acked: Set<string> }[] = [];
  private readonly listeners = new Set<(item: { readonly value: T; readonly acked: Set<string> }) => void>();

  add(value: T): void {
    const item = { value, acked: new Set<string>() };
    this.items.push(item);
    for (const listen of this.listeners) listen(item);
  }

  /** `pending`: also what came before and `consumer` has not acknowledged. */
  feed<E>({ consumer, signal }: Contract.Consumer, pending: boolean, event: (value: T, ack: () => Promise<void>) => E,
    watch?: WatchLaunches): Feed<E> {
    let observer: Lease | undefined;
    const feed = queuedFeed<E>(() => {
      this.listeners.delete(listen);
      signal?.removeEventListener("abort", abort);
      return observer?.close();
    }, { discardOnClose: true });
    const abort = (): void => { void feed.close(); };
    const listen = ({ value, acked }: { readonly value: T; readonly acked: Set<string> }): void => {
      if (!acked.has(consumer)) feed.push(event(value, async () => { acked.add(consumer); }));
    };
    if (signal?.aborted) { abort(); return feed; }
    observer = watch?.(error => feed.fail(error));
    if (pending) this.items.forEach(listen);
    this.listeners.add(listen);
    signal?.addEventListener("abort", abort, { once: true });
    return feed;
  }
}

const links = new Inbox<string>();
const opened = new Inbox<Document[]>();
let started = false;

function sort(args: readonly string[], from: string): void {
  const documents: Document[] = [];
  const { urls } = launchTargets(args, from, path => {
    if (!existsSync(path)) return false;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return false;
    documents.push({ path, size: stat.size });
    return true;
  });
  for (const url of urls) links.add(url);
  if (documents.length > 0) opened.add(documents);
}

function start(): void {
  if (started) return;
  started = true;
  sort(activationArgs(), cwd());
}

/** A later launch of the program, started in the directory `from`. */
export function launched(args: readonly string[], from: string): void {
  start();
  sort(args, from);
}

export function deepLinks(opts: Contract.Consumer & { start?: "pending" | "live" }, watch?: WatchLaunches): Feed<Contract.DeepLink & { ack(): Promise<void> }> {
  start();
  return links.feed(opts, opts.start !== "live", (url, ack) => ({ url, ack }), watch);
}
deepLinks satisfies typeof Contract.deepLinks;

export function openItems(opts: Contract.Consumer, watch?: WatchLaunches): Feed<Contract.OpenItems> {
  start();
  return opened.feed(opts, true, (documents, ack) => ({ selection: selectionOf(documents), ack }), watch);
}
openItems satisfies typeof Contract.openItems;

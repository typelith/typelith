// Linux app info, directories, reveal-in-file-manager and the cold-start arguments. Deep links and opened
// files reach a Linux program as its command line (the .desktop file's %u / %F); those of a later launch while the
// program runs come through the single instance (linux-instance.ts), so only a program that acquired it gets them.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed, type Lease, type OwnedSource, type Source } from "@lapisui/capability-types";
import { existsSync, mkdirSync, statSync, file } from "lith:fs";
import { homedir } from "lith:os";
import { basename, join, resolve } from "lith:path";
import { argv, cwd, env, execPath } from "lith:process";
import { programName, sandboxId } from "@typelith/bindgen-dbus/service";
import { FileManager1 } from "../gen/linux.gen.js";
import { SESSION, busError } from "./linux-dbus.js";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { entryName, fileUri, launchTargets, oldEntryName } from "./linux-map.js";

/** The AppImage this program is in, or null. A program that one starts inherits the variables, but is not under its mount. */
function appImage(): string | null {
  const image = env["APPIMAGE"], mount = env["APPDIR"];
  return image && mount && execPath.startsWith(mount + "/") ? image : null;
}

/** What starts this program again. An AppImage is mounted somewhere else at every start. */
export const launchPath = (): string => appImage() ?? execPath;

export function appInfo(): Contract.AppInfo {
  const id = sandboxId();
  if (id !== null) return { id, packaging: "sandbox" };
  if (appImage() !== null) return { id: null, packaging: "bundle" };
  return { id: null, packaging: "bare" };
}

export async function info(): Promise<Contract.AppInfo> {
  return appInfo();
}
info satisfies typeof Contract.info;

/** The application's name for per-application directories and the autostart entry: its id, else the executable's name. */
export function appName(): string {
  return entryName(rawName());
}

/** What earlier versions named it, or null when that is the same. */
export function oldAppName(): string | null {
  const old = oldEntryName(rawName());
  return old === appName() ? null : old;
}

const rawName = (): string => appInfo().id ?? programName();

export async function dirs(): Promise<Contract.AppDirs> {
  const home = homedir();
  const name = appName();
  const make = (path: string) => { mkdirSync(path, { recursive: true }); return path; };
  const cache = make(join(env["XDG_CACHE_HOME"] || join(home, ".cache"), name));
  return {
    data: make(join(env["XDG_DATA_HOME"] || join(home, ".local/share"), name)),
    cache,
    // never a name in /tmp: anyone can make that directory first
    temp: make(env["XDG_RUNTIME_DIR"] ? join(env["XDG_RUNTIME_DIR"], name) : join(cache, "tmp")),
  };
}
dirs satisfies typeof Contract.dirs;

export async function revealFile(pathOrFile: string | Source): Promise<void> {
  if (typeof pathOrFile !== "string") throw new PlatformError("UNSUPPORTED_OPTION", "a Source has no path to reveal");
  const path = resolve(pathOrFile);
  if (!existsSync(path)) throw new PlatformError("UNSUPPORTED_OPTION", `no such file: ${path}`);
  try {
    await FileManager1.proxy(SESSION, "org.freedesktop.FileManager1", "/org/freedesktop/FileManager1").showItems([fileUri(path)], "");
  } catch (error) {
    throw busError(error);
  }
}
revealFile satisfies typeof Contract.revealFile;

function sourceOf(path: string): OwnedSource & Lease {
  const f = file(path);
  return {
    name: basename(path), mimeType: f.type === "" ? "application/octet-stream" : f.type, size: statSync(path).size, replay: "reopen",
    openStream: async () => f.stream(), close: async () => {}, [Symbol.asyncDispose]: async () => {},
  };
}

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
  feed<E>({ consumer, signal }: Contract.Consumer, pending: boolean, event: (value: T, ack: () => Promise<void>) => E): Feed<E> {
    const feed = queuedFeed<E>(() => { this.listeners.delete(listen); }, { discardOnClose: true });
    const listen = ({ value, acked }: { readonly value: T; readonly acked: Set<string> }): void => {
      if (!acked.has(consumer)) feed.push(event(value, async () => { acked.add(consumer); }));
    };
    if (pending) this.items.forEach(listen);
    this.listeners.add(listen);
    signal?.addEventListener("abort", () => { void feed.close(); }, { once: true });
    if (signal?.aborted) void feed.close();
    return feed;
  }
}

const links = new Inbox<string>();
const opened = new Inbox<Contract.OpenItemSelection>();
let started = false;

function sort(args: readonly string[], from: string): void {
  const { files, urls } = launchTargets(args, from, path => existsSync(path) && statSync(path).isFile());
  for (const url of urls) links.add(url);
  if (files.length > 0) opened.add({ files: files.map(sourceOf), close: async () => {}, [Symbol.asyncDispose]: async () => {} });
}

function start(): void {
  if (started) return;
  started = true;
  sort(argv.slice(2), cwd());
}

/** A later launch of the program (linux-instance.ts), started in the directory `from`. */
export function launched(args: readonly string[], from: string): void {
  start();
  sort(args, from);
}

export function deepLinks(opts: Contract.Consumer & { start?: "pending" | "live" }): Feed<Contract.DeepLink & { ack(): Promise<void> }> {
  start();
  return links.feed(opts, opts.start !== "live", (url, ack) => ({ url, ack }));
}
deepLinks satisfies typeof Contract.deepLinks;

export function openItems(opts: Contract.Consumer): Feed<Contract.OpenItems> {
  start();
  return opened.feed(opts, true, (selection, ack) => ({ selection, ack }));
}
openItems satisfies typeof Contract.openItems;

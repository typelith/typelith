import type * as Contract from "../contract.d.ts";
import type { Bytes, Feed, Lease, UserAction } from "@lapisui/capability-types";
import { existsSync, statSync, file } from "lith:fs";
import { basename } from "lith:path";
import { cwd, env } from "lith:process";
import { activationArgs } from "./instance.js";
import { LaunchHub } from "./launch-hub.js";
import { launchTargets } from "./linux-map.js";

interface Document { path: string; size: number }

export interface RawDesktopLaunch {
  readonly args: readonly string[];
  readonly from: string;
  readonly userAction?: UserAction;
}

function sourceOf({ path, size }: Document): Contract.OpenedFile {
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

function materialize({ args, from, userAction }: RawDesktopLaunch): Contract.Launch {
  const documents: Document[] = [];
  const { urls } = launchTargets(args, from, path => {
    if (!existsSync(path)) return false;
    const stat = statSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return false;
    documents.push({ path, size: stat.size });
    return true;
  });
  const files = documents.map(sourceOf);
  return userAction === undefined ? { args, urls, files } : { args, urls, files, userAction };
}

let externalPull: (() => RawDesktopLaunch | null) | undefined;
let externalWatch: ((wake: () => void, fail: (error: unknown) => void) => Lease) | undefined;

/** Installs an optional native backlog/watcher (macOS Apple Events) shared with the single-reader LaunchHub. */
export function setExternalLaunches(
  pull: () => RawDesktopLaunch | null,
  watch: (wake: () => void, fail: (error: unknown) => void) => Lease,
): void {
  externalPull = pull;
  externalWatch = watch;
}

const hub = new LaunchHub<RawDesktopLaunch>({
  materialize,
  pullExternal: () => externalPull?.() ?? null,
  watch: (wake, fail) => externalWatch?.(wake, fail) ?? { close: async () => {}, [Symbol.asyncDispose]: async () => {} },
  init() {
    const args = activationArgs();
    if (args.length === 0) return;
    const token = env["XDG_ACTIVATION_TOKEN"] || env["DESKTOP_STARTUP_ID"];
    hub.enqueue({ args, from: cwd(), userAction: token ? { activationToken: token } : {} });
  },
});

/** A later launch of the program, started in the directory `from`. */
export function launched(args: readonly string[], from: string, userAction: UserAction = {}): void {
  hub.enqueue({ args, from, userAction });
}

export function launches(opts?: { signal?: AbortSignal }): Feed<Contract.Launch> {
  return hub.open(opts);
}
launches satisfies typeof Contract.launches;

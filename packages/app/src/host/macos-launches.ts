import { PlatformError } from "@lapisui/capability-types";
import type * as Contract from "../contract.d.ts";
import { deepLinks as links, launched, openItems as items, type WatchLaunches } from "./launches.js";
import { LaunchObserver } from "./macos-services.js";

const watch: WatchLaunches = fail => {
  let closed = false;
  function drain(): void {
    // A single take transfers each batch once, even when both feeds heard the notification.
    for (const urls of observer.take()) launched(urls, "/");
  }
  const observer = LaunchObserver.init(() => {
    if (closed) return;
    try { drain(); } catch (error) { fail(new PlatformError("INTERNAL", error)); }
  });
  const close = (): Promise<void> => {
    closed = true;
    return observer.close();
  };
  try { drain(); } catch (error) {
    void close();
    throw new PlatformError("INTERNAL", error);
  }
  return { close, [Symbol.asyncDispose]: close };
};

function check(opts: Contract.Consumer): void {
  if (!opts.consumer) throw new PlatformError("UNSUPPORTED_OPTION", "consumer is required");
}

export const deepLinks: typeof Contract.deepLinks = opts => {
  check(opts);
  return links(opts, watch);
};

export const openItems: typeof Contract.openItems = opts => {
  check(opts);
  return items(opts, watch);
};

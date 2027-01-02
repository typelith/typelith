import { PlatformError } from "@lapisui/capability-types";
import { observeNotifications } from "@lapisui/capability-types/objc";
import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";
import { deepLinks as links, launched, openItems as items, type WatchLaunches } from "./launches.js";

// The window host owns the delegate, including launches received before this package subscribes.
// The observer only wakes the reader. A synchronous take also orders a live subscription after its backlog.
export function takeLaunches(): string[][] {
  using batches = App.NSMutableArray.init();
  using center = App.NSNotificationCenter.defaultCenter;
  center.postNotificationNameObject("LapisTakeLaunches", batches);
  return batches.as("NSArray<NSArray<NSString>>");
}

const watch: WatchLaunches = fail => {
  let closed = false;
  function drain(): void {
    // A single take transfers each batch once, even when both feeds heard the notification.
    for (const urls of takeLaunches()) launched(urls, "/");
  }
  const observer = observeNotifications("LapisLaunchAvailable", () => {
    if (closed) return;
    try { drain(); } catch (error) { fail(new PlatformError("INTERNAL", error)); }
  });
  const close = async (): Promise<void> => {
    closed = true;
    observer.close();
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

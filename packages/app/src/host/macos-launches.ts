import { PlatformError } from "@lapisui/capability-types";
import { observeNotifications } from "@lapisui/capability-types/objc";
import type * as Contract from "../contract.d.ts";
import * as App from "../gen/macos.gen.js";
import { launches as desktopLaunches, setExternalLaunches, type RawDesktopLaunch } from "./launches.js";

// The window host owns the delegate, including launches received before this package subscribes.
// The observer only wakes the reader. A synchronous take transfers each batch once into a local FIFO
// so closing the feed after reading one batch leaves any remaining batches intact for the next reader.
export function takeLaunches(): string[][] {
  using batches = App.NSMutableArray.init();
  using center = App.NSNotificationCenter.defaultCenter;
  center.postNotificationNameObject("LapisTakeLaunches", batches);
  return batches.as("NSArray<NSArray<NSString>>");
}

const pending: string[][] = [];

function pullBatch(): RawDesktopLaunch | null {
  if (pending.length === 0) {
    try { pending.push(...takeLaunches()); }
    catch (error) { throw new PlatformError("INTERNAL", error); }
  }
  const urls = pending.shift();
  return urls === undefined ? null : { args: urls, from: "/", userAction: {} };
}

setExternalLaunches(pullBatch, (wake, fail) => {
  let closed = false;
  const observer = observeNotifications("LapisLaunchAvailable", () => {
    if (closed) return;
    try { wake(); } catch (error) { fail(new PlatformError("INTERNAL", error)); }
  });
  const close = async (): Promise<void> => {
    closed = true;
    observer.close();
  };
  return { close, [Symbol.asyncDispose]: close };
});

export const launches: typeof Contract.launches = opts => desktopLaunches(opts);

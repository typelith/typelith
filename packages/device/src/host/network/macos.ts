import type * as Contract from "../../network/contract.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latestFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { swiftTransport } from "@typelith/bindgen-darwin";
import { PathUpdates, installTransport, type PathInfo } from "../../gen/macos-DeviceNetwork.gen.js";
import { networkOf, statusOf } from "./macos-map.js";
import { others } from "./others.js";

installTransport(swiftTransport("DeviceNetwork"));

// currentPath can still be the initial unsatisfied placeholder. The first callback has the real path.
function follow<T>(subscribe: (emit: (value: T) => void) => (path: PathInfo) => void): Feed<T> {
  let monitor: PathUpdates | undefined;
  const timeout = setTimeout(() => feed.fail(new PlatformError("TIMED_OUT", "no initial path from NWPathMonitor")), 30000);
  const feed: EventFeed<T> = latestFeed<T>(async () => {
    clearTimeout(timeout);
    await monitor?.close();
  });
  const receive = subscribe(value => feed.push(value));
  try {
    monitor = PathUpdates.init(path => {
      clearTimeout(timeout);
      receive(path);
    });
  } catch (error) {
    feed.fail(error);
  }
  return feed;
}

export function watchNetwork(): Feed<Contract.NetworkStatus> {
  return follow<Contract.NetworkStatus>(emit => {
    let last: Contract.NetworkStatus | undefined;
    return path => {
      const status = statusOf(path);
      if (last?.internet === status.internet && last.metered === status.metered) return;
      last = status;
      emit(status);
    };
  });
}
watchNetwork satisfies typeof Contract.watchNetwork;

export function watchDefaultNetwork(): Feed<string | null> {
  return follow<string | null>(emit => {
    const other = others(emit);
    return path => other(networkOf(path));
  });
}
watchDefaultNetwork satisfies typeof Contract.watchDefaultNetwork;

export async function networkStatus(): Promise<Contract.NetworkStatus> {
  await using feed = watchNetwork();
  const first = await feed[Symbol.asyncIterator]().next();
  if (first.done) throw new PlatformError("INTERNAL", "NWPathMonitor ended before the first path");
  return first.value;
}
networkStatus satisfies typeof Contract.networkStatus;

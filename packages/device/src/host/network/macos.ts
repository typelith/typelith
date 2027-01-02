import type * as Contract from "../../network/contract.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { latestFeed, type EventFeed } from "@lapisui/capability-types/feed";
import { toBuffer, toString, type objc } from "lith:ffi";
import * as Device from "../../gen/macos.gen.js";
import { networkOf, statusOf, type PathInfo } from "./macos-map.js";
import { others } from "./others.js";

const QUEUE_LABEL = new TextEncoder().encode("device.network\0");
const AF_INET = 2;
const AF_INET6 = 30;

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

/** Use the address bytes directly even when Network.framework redacts debug descriptions. */
function gatewayKey(endpoint: objc.ObjcObject<"NSObject">): string {
  const type = Device.nw_endpoint_get_type(endpoint);
  if (type === Device.nw_endpoint_type_address) {
    const sa = Device.nw_endpoint_get_address(endpoint);
    if (sa !== 0n) {
      const head = toBuffer(sa, 4, true);
      const family = head[1]!;
      const port = (head[2]! << 8) | head[3]!;
      if (family === AF_INET) return `${hex(toBuffer(sa + 4n, 4, true))}:${port}`;
      if (family === AF_INET6) return `${hex(toBuffer(sa + 8n, 16, true))}:${port}`;
    }
  }
  if (type === Device.nw_endpoint_type_host) {
    const hostPtr = Device.nw_endpoint_get_hostname(endpoint);
    const host = hostPtr === 0n ? "" : toString(hostPtr) ?? "";
    return `${host}:${Device.nw_endpoint_get_port(endpoint)}`;
  }
  return `type:${type}`;
}

function readPath(path: objc.Instance<"NSObject">): PathInfo {
  using p = path;
  const status = Device.nw_path_get_status(p);
  const isExpensive = Device.nw_path_is_expensive(p);
  const isConstrained = Device.nw_path_is_constrained(p);
  let firstInterface: string | undefined;
  Device.nw_path_enumerate_interfaces(p, iface => {
    using i = iface;
    const ptr = Device.nw_interface_get_name(i);
    if (ptr !== 0n) firstInterface = toString(ptr) ?? undefined;
    return false;
  });
  const gateways: string[] = [];
  Device.nw_path_enumerate_gateways(p, endpoint => {
    using ep = endpoint;
    gateways.push(gatewayKey(ep));
    return true;
  });
  return { status, isExpensive, isConstrained, firstInterface, gateways };
}

// currentPath can still be the initial unsatisfied placeholder. The first callback has the real path.
function follow<T>(
  subscribe: (emit: (value: T) => void) => (path: PathInfo) => void,
  signal?: AbortSignal,
): Feed<T> {
  let queue: objc.Instance<"NSObject"> | undefined;
  let monitor: objc.Instance<"NSObject"> | undefined;
  let started = false;
  const cancelled = Promise.withResolvers<void>();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const feed: EventFeed<T> = latestFeed<T>(async () => {
    clearTimeout(timeout);
    try {
      if (started && monitor !== undefined) {
        Device.nw_path_monitor_cancel(monitor);
        await cancelled.promise;
      }
    } finally {
      monitor?.close();
      monitor = undefined;
      queue?.close();
      queue = undefined;
    }
  }, { signal });
  if (feed.closed) return feed;
  timeout = setTimeout(() => feed.fail(new PlatformError("TIMED_OUT", "no initial path from NWPathMonitor")), 30000);
  const receive = subscribe(value => feed.push(value));
  try {
    queue = Device.dispatch_queue_create(QUEUE_LABEL, null);
    monitor = Device.nw_path_monitor_create();
    Device.nw_path_monitor_set_queue(monitor, queue);
    Device.nw_path_monitor_set_update_handler(monitor, path => {
      clearTimeout(timeout);
      receive(readPath(path));
    });
    Device.nw_path_monitor_set_cancel_handler(monitor, () => cancelled.resolve());
    Device.nw_path_monitor_start(monitor);
    started = true;
  } catch (error) {
    feed.fail(error);
  }
  return feed;
}

export function watch(opts?: { signal?: AbortSignal }): Feed<Contract.NetworkStatus> {
  return follow<Contract.NetworkStatus>(emit => {
    let last: Contract.NetworkStatus | undefined;
    return path => {
      const status = statusOf(path);
      if (last?.internet === status.internet && last.metered === status.metered) return;
      last = status;
      emit(status);
    };
  }, opts?.signal);
}
watch satisfies typeof Contract.watch;

export function watchDefault(opts?: { signal?: AbortSignal }): Feed<string | null> {
  return follow<string | null>(emit => {
    const other = others(emit);
    return path => other(networkOf(path));
  }, opts?.signal);
}
watchDefault satisfies typeof Contract.watchDefault;

export async function status(): Promise<Contract.NetworkStatus> {
  await using feed = watch();
  const first = await feed[Symbol.asyncIterator]().next();
  if (first.done) throw new PlatformError("INTERNAL", "NWPathMonitor ended before the first path");
  return first.value;
}
status satisfies typeof Contract.status;

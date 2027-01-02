// Android: @lapisui/device/network over `jni` of `lith:ffi` on ConnectivityManager.
//   status                getActiveNetwork() → getNetworkCapabilities(): platform validation verdict (VALIDATED / CAPTIVE_PORTAL)
//   watch, watchDefault   registerDefaultNetworkCallback with ConnectivityManager$NetworkCallback.extend (onCapabilitiesChanged / onLost)
import { jni } from "lith:ffi";
import type * as Contract from "../../network/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { aborted, latest } from "@lapisui/capability-types/feed";
import { systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import { ConnectivityManager, Network, NetworkCapabilities } from "../../gen/android.gen.js";
import { NET_CAPABILITY, statusOf } from "./android-map.js";
import { others } from "./others.js";

const CONNECTIVITY_SERVICE = "connectivity"; // Context.CONNECTIVITY_SERVICE

function connectivity(): ConnectivityManager {
  using raw = systemService(CONNECTIVITY_SERVICE);
  if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return new ConnectivityManager(raw.as("android.net.ConnectivityManager"));
}

function capabilitiesOf(caps: NetworkCapabilities | null): Contract.NetworkStatus {
  if (caps === null) return statusOf(null);
  return statusOf({
    internet: caps.hasCapability(NET_CAPABILITY.INTERNET),
    validated: caps.hasCapability(NET_CAPABILITY.VALIDATED),
    captive: caps.hasCapability(NET_CAPABILITY.CAPTIVE_PORTAL),
    notMetered: caps.hasCapability(NET_CAPABILITY.NOT_METERED),
  });
}

export const status: typeof Contract.status = async () => {
  try {
    using cm = connectivity();
    using net = cm.getActiveNetwork();
    if (net === null) return statusOf(null);
    using caps = cm.getNetworkCapabilities(net);
    return capabilitiesOf(caps);
  } catch (e) { throw javaError(e); }
};

/** Calls `now` with the default network whenever something of it changes, and with null when it is lost. */
async function follow(now: (network: Network | null, capabilities: NetworkCapabilities | null) => void, signal: AbortSignal): Promise<void> {
  try {
    using cm = connectivity();
    using Callback = jni.find("android.net.ConnectivityManager$NetworkCallback").extend({
      arguments: [],
      methods: {
        onCapabilitiesChanged: {
          arguments: ["android.net.Network", "android.net.NetworkCapabilities"], return: "void", timeout: 0,
          call(self, network, capabilities) {
            using _s = self;
            using net = new Network(network);
            using caps = new NetworkCapabilities(capabilities);
            now(net, caps);
          },
        },
        onLost: {
          arguments: ["android.net.Network"], return: "void", timeout: 0,
          call(self, network) {
            using _s = self;
            using _n = network;
            now(null, null);
          },
        },
      },
    }).ref();
    using callback = Callback.create();
    await cm.registerDefaultNetworkCallback(callback);
    try {
      await aborted(signal);
    } finally {
      await cm.unregisterNetworkCallback(callback);
    }
  } catch (e) { throw javaError(e); }
}

export const watch: typeof Contract.watch = opts => latest<Contract.NetworkStatus>((emit, signal) => follow((_, capabilities) => {
  if (!signal.aborted) emit(capabilitiesOf(capabilities));
}, signal), opts?.signal);

/** Every connection to a network has a handle of its own. */
export const watchDefault: typeof Contract.watchDefault = opts => latest<string | null>((emit, signal) => {
  const other = others(emit);
  return follow((network) => {
    if (!signal.aborted) other(network === null ? null : String(network.getNetworkHandle()));
  }, signal);
}, opts?.signal);

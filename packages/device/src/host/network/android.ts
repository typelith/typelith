// Android: @lapisui/device/network over the real JNI bridge (@typelith/bindgen-android). ConnectivityManager of Context.getSystemService
// (`--cast`), ACCESS_NETWORK_STATE (a normal permission, synthesized into the manifest from lith-native.json).
//   networkStatus  getActiveNetwork() → getNetworkCapabilities(): the platform's own validation verdict (VALIDATED / CAPTIVE_PORTAL)
//   watchNetwork, watchDefaultNetwork   registerDefaultNetworkCallback with a woven NetworkCallback (`--weave`): onCapabilitiesChanged / onLost
import type * as Contract from "../../network/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { Lith_android_net_ConnectivityManager_2NetworkCallback, type Network, type NetworkCapabilities, type ConnectivityManager, type Context } from "../../gen/android.gen.js";
import { applicationContext } from "../android-bridge.js";
import { latest } from "@lapisui/capability-types/feed";
import { NET_CAPABILITY, statusOf } from "./android-map.js";
import { others } from "./others.js";

const CONNECTIVITY_SERVICE = "connectivity"; // Context.CONNECTIVITY_SERVICE

function connectivity(app: Context): ConnectivityManager {
  const cm = app.getSystemServiceAsConnectivityManager(CONNECTIVITY_SERVICE);
  if (cm === undefined) throw new PlatformError("HARDWARE_UNAVAILABLE");
  return cm;
}

/** Reads (and closes) the capabilities; null when there are none. */
function capabilitiesOf(caps: NetworkCapabilities | undefined): Contract.NetworkStatus {
  if (caps === undefined) return statusOf(null);
  try {
    return statusOf({
      internet: caps.hasCapability(NET_CAPABILITY.INTERNET),
      validated: caps.hasCapability(NET_CAPABILITY.VALIDATED),
      captive: caps.hasCapability(NET_CAPABILITY.CAPTIVE_PORTAL),
      notMetered: caps.hasCapability(NET_CAPABILITY.NOT_METERED),
    });
  } finally {
    void caps.close();
  }
}

export const networkStatus: typeof Contract.networkStatus = async () => {
  const cm = connectivity(applicationContext());
  try {
    const net = cm.getActiveNetwork();
    if (net === undefined) return statusOf(null);
    try { return capabilitiesOf(cm.getNetworkCapabilities(net)); } finally { void net.close(); }
  } finally {
    void cm.close();
  }
};

/** Calls `now` with the default network whenever something of it changes, and with undefined when it is lost. */
async function follow(now: (network: Network | undefined, capabilities: NetworkCapabilities | undefined) => void, signal: AbortSignal): Promise<void> {
  const cm = connectivity(applicationContext());
  const callback = Lith_android_net_ConnectivityManager_2NetworkCallback.from(
    (network, capabilities) => {
      try { now(network, capabilities); } finally { void network?.close(); }
    },
    (network) => {
      void network?.close();
      now(undefined, undefined);
    },
  );
  cm.registerDefaultNetworkCallback(callback);
  try {
    if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  } finally {
    cm.unregisterNetworkCallback(callback);
    await callback.close();
    await cm.close();
  }
}

export const watchNetwork: typeof Contract.watchNetwork = () => latest<Contract.NetworkStatus>((emit, signal) => follow((_, capabilities) => {
  const status = capabilitiesOf(capabilities);
  if (!signal.aborted) emit(status);
}, signal));

/** Every connection to a network has a handle of its own. */
export const watchDefaultNetwork: typeof Contract.watchDefaultNetwork = () => latest<string | null>((emit, signal) => {
  const other = others(emit);
  return follow((network, capabilities) => {
    void capabilities?.close();
    if (!signal.aborted) other(network === undefined ? null : String(network.getNetworkHandle()));
  }, signal);
});

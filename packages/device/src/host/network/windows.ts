// Windows (@lapisui/device/network): WinRT Windows.Networking.Connectivity.NetworkInformation,
// projected from Windows.Networking.winmd into ../../gen/windows-network.gen.ts via `lith bindgen winmd --ffi`.
// Read-only: queries Windows NCSI connectivity level and connection cost without sending network probes.
import type * as Contract from "../../network/contract.ts";
import { NetworkConnectivityLevel, NetworkCostType, NetworkInformation } from "../../gen/windows-network.gen.js";
import { aborted, latest } from "@lapisui/capability-types/feed";
import { nameOf, others } from "./others.js";

function internetOf(level: number): Contract.NetworkStatus["internet"] {
  switch (level) {
    case NetworkConnectivityLevel.InternetAccess: return "validated";
    case NetworkConnectivityLevel.ConstrainedInternetAccess: return "captive";
    case NetworkConnectivityLevel.None: return "none";
    default: return "limited";
  }
}

function meteredOf(cost: number, roaming: boolean, overLimit: boolean): boolean | null {
  if (roaming || overLimit) return true;
  switch (cost) {
    case NetworkCostType.Fixed:
    case NetworkCostType.Variable: return true;
    case NetworkCostType.Unrestricted: return false;
    default: return null;
  }
}

function snapshot(): Contract.NetworkStatus {
  using profile = NetworkInformation.getInternetConnectionProfile();
  if (profile === null) return { internet: "none", metered: null };
  const internet = internetOf(profile.getNetworkConnectivityLevel());
  using cost = profile.getConnectionCost();
  const metered = cost === null ? null : meteredOf(cost.networkCostType, cost.roaming, cost.overDataLimit);
  return { internet, metered };
}

export async function status(): Promise<Contract.NetworkStatus> {
  return snapshot();
}
status satisfies typeof Contract.status;

async function follow(emit: (status: Contract.NetworkStatus) => void, signal: AbortSignal): Promise<void> {
  using _sub = NetworkInformation.onNetworkStatusChanged(sender => {
    sender?.close();
    if (signal.aborted) return;
    // a profile that goes away while it is read: nothing to tell, the next change does
    try { emit(snapshot()); } catch {}
  });
  emit(snapshot());
  await aborted(signal);
}

export function watch(opts?: { signal?: AbortSignal }) { return latest<Contract.NetworkStatus>(follow, opts?.signal); }
watch satisfies typeof Contract.watch;

export function watchDefault(opts?: { signal?: AbortSignal }) {
  return latest<string | null>((emit, signal) => {
    const other = others(emit);
    return follow(status => { other(nameOf(status)); }, signal);
  }, opts?.signal);
}
watchDefault satisfies typeof Contract.watchDefault;

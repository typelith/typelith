// Windows (@lapisui/device/network): WinRT Windows.Networking.Connectivity.NetworkInformation,
// projected from Windows.Networking.winmd into ../../gen/windows-network.gen.ts via `lith bindgen winmd`.
// Read-only: queries Windows NCSI connectivity level and connection cost without sending network probes.
import type * as Contract from "../../network/contract.ts";
import { winrtTransport } from "@typelith/bindgen-windows";
import * as TABLE from "../../gen/windows-network.winrt.gen.js";
import {
  NetworkInformation, installTransport,
  type NetworkConnectivityLevel, type NetworkCostType,
} from "../../gen/windows-network.gen.js";
import { latest } from "@lapisui/capability-types/feed";
import { nameOf, others } from "./others.js";

installTransport(winrtTransport(TABLE));

function internetOf(level: NetworkConnectivityLevel): Contract.NetworkStatus["internet"] {
  switch (level.kind) {
    case "internetAccess": return "validated";
    case "constrainedInternetAccess": return "captive";
    case "localAccess":
    case "unrecognized": return "limited";
    case "none": return "none";
  }
}

function meteredOf(cost: NetworkCostType, roaming: boolean, overLimit: boolean): boolean | null {
  if (roaming || overLimit) return true;
  switch (cost.kind) {
    case "fixed":
    case "variable": return true;
    case "unrestricted": return false;
    case "unknown":
    case "unrecognized": return null;
  }
}

async function snapshot(): Promise<Contract.NetworkStatus> {
  const profile = NetworkInformation.getInternetConnectionProfile();
  if (profile === undefined) return { internet: "none", metered: null };
  try {
    const internet = internetOf(profile.getNetworkConnectivityLevel());
    const cost = profile.getConnectionCost();
    let metered: boolean | null = null;
    if (cost !== undefined) {
      try {
        metered = meteredOf(cost.getNetworkCostType(), cost.getRoaming(), cost.getOverDataLimit());
      } finally {
        await cost.close();
      }
    }
    return { internet, metered };
  } finally {
    await profile.close();
  }
}

export async function networkStatus(): Promise<Contract.NetworkStatus> {
  return snapshot();
}
networkStatus satisfies typeof Contract.networkStatus;

async function follow(emit: (status: Contract.NetworkStatus) => void, signal: AbortSignal): Promise<void> {
  const token = NetworkInformation.onNetworkStatusChanged(async () => {
    if (signal.aborted) return;
    // a profile that goes away while it is read: nothing to tell, the next change does
    try { emit(await snapshot()); } catch {}
  });
  try {
    emit(await snapshot());
    if (!signal.aborted) {
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    }
  } finally {
    NetworkInformation.offNetworkStatusChanged(token);
  }
}

export function watchNetwork() { return latest<Contract.NetworkStatus>(follow); }
watchNetwork satisfies typeof Contract.watchNetwork;

export function watchDefaultNetwork() {
  return latest<string | null>((emit, signal) => {
    const other = others(emit);
    return follow(status => { other(nameOf(status)); }, signal);
  });
}
watchDefaultNetwork satisfies typeof Contract.watchDefaultNetwork;

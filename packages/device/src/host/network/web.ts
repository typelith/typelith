import type * as Contract from "../../network/contract.ts";
import { PlatformError } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";
import { nameOf, others } from "./others.js";

type NetworkNavigator = Navigator & { connection?: EventTarget & { metered?: boolean } };

function snapshot(): Contract.NetworkStatus {
  const nav: NetworkNavigator | undefined = globalThis.navigator;
  if (typeof nav?.onLine !== "boolean") throw new PlatformError("UNSUPPORTED_OS");
  // Neither an active interface nor saveData is proof of reachability or cost.
  return { internet: nav.onLine ? "unknown" : "none", metered: nav.connection?.metered ?? null };
}

export async function networkStatus() {
  return snapshot();
}
networkStatus satisfies typeof Contract.networkStatus;

async function follow(emit: (status: Contract.NetworkStatus) => void, signal: AbortSignal): Promise<void> {
  if (!globalThis.addEventListener) throw new PlatformError("UNSUPPORTED_OS");
  const update = () => emit(snapshot());
  update();
  globalThis.addEventListener("online", update, { signal });
  globalThis.addEventListener("offline", update, { signal });
  (navigator as NetworkNavigator).connection?.addEventListener("change", update, { signal });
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

import type { NetworkStatus } from "../../network/contract.ts";
import type { PathInfo } from "../../gen/macos-DeviceNetwork.gen.js";

export function statusOf(path: PathInfo): NetworkStatus {
  // A satisfied path has a route. Network.framework gives no internet validation result.
  return {
    internet: path.status === "unsatisfied" ? "none" : path.status === "requiresConnection" ? "limited" : "unknown",
    metered: path.isExpensive || path.isConstrained,
  };
}

export function networkOf(path: PathInfo): string | null {
  if (path.status === "unsatisfied" || path.firstInterface === undefined) return null;
  // Reordering the same gateways does not change the default network.
  return [path.firstInterface, ...[...path.gateways].sort()].join(" ");
}

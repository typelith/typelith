import type { NetworkStatus } from "../../network/contract.ts";

export interface PathInfo {
  readonly status: number; // nw_path_status_t: 1 satisfied, 2 unsatisfied, 3 satisfiable (requiresConnection)
  readonly isExpensive: boolean;
  readonly isConstrained: boolean;
  readonly firstInterface: string | undefined;
  readonly gateways: readonly string[];
}

export function statusOf(path: PathInfo): NetworkStatus {
  // A satisfied path has a route. Network.framework gives no internet validation result.
  return {
    internet: path.status === 2 ? "none" : path.status === 3 ? "limited" : "unknown",
    metered: path.isExpensive || path.isConstrained,
  };
}

export function networkOf(path: PathInfo): string | null {
  if (path.status === 2 || path.firstInterface === undefined) return null;
  // Reordering the same gateways does not change the default network.
  return [path.firstInterface, ...[...path.gateways].sort()].join(" ");
}

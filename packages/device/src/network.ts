import type * as Contract from "./network/contract.ts";
import * as host from "#host/network";

export type * from "./network/contract.ts";
export { PlatformError } from "@lapisui/capability-types";
export const networkStatus: typeof Contract.networkStatus = host.networkStatus;
export const watchNetwork: typeof Contract.watchNetwork = host.watchNetwork;
export const watchDefaultNetwork: typeof Contract.watchDefaultNetwork = host.watchDefaultNetwork;

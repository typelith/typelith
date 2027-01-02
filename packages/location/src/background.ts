import type * as Contract from "./contract.d.ts";
import * as host from "#host/background";

export type { LocationPermission, GeoPosition, LocationOptions, Fence, Crossing } from "./contract.d.ts";
export { PlatformError, type Permission, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const permission: typeof Contract.permission = host.permission;
export const watch: typeof Contract.watch = host.watch;
export const monitor: typeof Contract.monitor = host.monitor;
export const crossings: typeof Contract.crossings = host.crossings;

import type * as Contract from "./contract.d.ts";
import * as host from "#host/background";

export type { Granted, LocationPermission, GeoPosition, LocationOptions, Fence, Crossing } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const requestBackground: typeof Contract.requestBackground = host.requestBackground;
export const watchBackground: typeof Contract.watchBackground = host.watchBackground;
export const monitor: typeof Contract.monitor = host.monitor;
export const crossings: typeof Contract.crossings = host.crossings;

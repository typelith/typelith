import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { LocationPermission, GeoPosition, LocationOptions, Granted } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const getPermission: typeof Contract.getPermission = host.getPermission;
export const requestForeground: typeof Contract.requestForeground = host.requestForeground;
export const current: typeof Contract.current = host.current;
export const watch: typeof Contract.watch = host.watch;

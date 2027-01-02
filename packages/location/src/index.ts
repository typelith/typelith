import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { LocationPermission, GeoPosition, LocationOptions } from "./contract.d.ts";
export { PlatformError, type Permission, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const permission: typeof Contract.permission = host.permission;
export const current: typeof Contract.current = host.current;
export const watch: typeof Contract.watch = host.watch;

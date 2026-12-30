import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { CameraSession } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const getPermission: typeof Contract.getPermission = host.getPermission;
export const open: typeof Contract.open = host.open;

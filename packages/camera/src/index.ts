import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { CameraSession } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed, type Permission } from "@lapisui/capability-types";
export const permission: typeof Contract.permission = host.permission;
export const open: typeof Contract.open = host.open;

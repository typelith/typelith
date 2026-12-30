import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { Device, Characteristic, BleConnection } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const scan: typeof Contract.scan = host.scan;

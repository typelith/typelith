import type * as Contract from "./contract.d.ts";
import * as host from "#host/alarm";

export type { Notice } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const available: typeof Contract.available = host.available;
export const schedule: typeof Contract.schedule = host.schedule;
export const cancel: typeof Contract.cancel = host.cancel;

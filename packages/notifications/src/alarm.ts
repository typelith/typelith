import type * as Contract from "./contract.d.ts";
import * as host from "#host/alarm";

export type { Notice } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/core-types";
export const canScheduleExactAlarms: typeof Contract.canScheduleExactAlarms = host.canScheduleExactAlarms;
export const scheduleExact: typeof Contract.scheduleExact = host.scheduleExact;
export const cancelExact: typeof Contract.cancelExact = host.cancelExact;

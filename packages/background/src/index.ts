import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { ScheduleOptions, TaskContext, TaskEntry } from "./contract.d.ts";
export { PlatformError } from "@lapisui/capability-types";
export const schedule: typeof Contract.schedule = host.schedule;
export const cancel: typeof Contract.cancel = host.cancel;

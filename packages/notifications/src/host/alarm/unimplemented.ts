import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const canScheduleExactAlarms: typeof Contract.canScheduleExactAlarms = reject;
export const scheduleExact: typeof Contract.scheduleExact = reject;
export const cancelExact: typeof Contract.cancelExact = reject;

import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const canScheduleExactAlarms: typeof Contract.canScheduleExactAlarms = reject;
export const scheduleExact: typeof Contract.scheduleExact = reject;
export const cancelExact: typeof Contract.cancelExact = reject;

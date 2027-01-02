import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const available: typeof Contract.available = reject;
export const schedule: typeof Contract.schedule = reject;
export const cancel: typeof Contract.cancel = reject;

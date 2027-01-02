import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const available: typeof Contract.available = reject;
export const schedule: typeof Contract.schedule = reject;
export const cancel: typeof Contract.cancel = reject;

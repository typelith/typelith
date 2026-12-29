import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/core-types";

async function reject(): Promise<never> { return unsupported(); }

export const schedule: typeof Contract.schedule = reject;
export const cancel: typeof Contract.cancel = reject;

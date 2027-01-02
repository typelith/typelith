import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
async function reject(): Promise<never> { return fail(); }

export const available: typeof Contract.available = reject;
export const open: typeof Contract.open = reject;
export const write: typeof Contract.write = reject;

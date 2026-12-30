import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
async function reject(): Promise<never> { return fail(); }

export const openInApp: typeof Contract.openInApp = reject;
export const openAuthSession: typeof Contract.openAuthSession = reject;

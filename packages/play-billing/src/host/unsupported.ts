import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("UNSUPPORTED_OS"); }
async function reject(): Promise<never> { return fail(); }

export const createBillingClient: typeof Contract.createBillingClient = reject;

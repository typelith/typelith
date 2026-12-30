import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const status: typeof Contract.status = reject;
export const authenticate: typeof Contract.authenticate = reject;

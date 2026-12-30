import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

// Nothing on these platforms hands a received push message to the application yet.
async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const register: typeof Contract.register = reject;
export const unregister: typeof Contract.unregister = reject;

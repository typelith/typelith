import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

// A web view cannot take a place in the layout yet; one laid over the whole window would hide the application.
export const open: typeof Contract.open = async () => { throw new PlatformError("NOT_IMPLEMENTED"); };

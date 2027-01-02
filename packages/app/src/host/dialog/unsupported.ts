import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("UNSUPPORTED_OS"); }

export const alert: typeof Contract.alert = reject;
export const confirm: typeof Contract.confirm = reject;

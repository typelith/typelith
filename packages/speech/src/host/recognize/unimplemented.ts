import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const getPermissions: typeof Contract.getPermissions = reject;
export const requestPermissions: typeof Contract.requestPermissions = reject;
export const recognize: typeof Contract.recognize = reject;

import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const record: typeof Contract.record = reject;
export const openPcmStream: typeof Contract.openPcmStream = reject;

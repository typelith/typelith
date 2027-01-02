import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const manageSelection: typeof Contract.manageSelection = reject;
export const list: typeof Contract.list = reject;
export const info: typeof Contract.info = reject;
export const open: typeof Contract.open = reject;
export const remove: typeof Contract.remove = reject;

import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const list: typeof Contract.list = reject;
export const create: typeof Contract.create = reject;
export const update: typeof Contract.update = reject;
export const remove: typeof Contract.remove = reject;

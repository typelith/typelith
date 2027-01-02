import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const list: typeof Contract.list = reject;
export const create: typeof Contract.create = reject;
export const update: typeof Contract.update = reject;
export const remove: typeof Contract.remove = reject;

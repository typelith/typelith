import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
import { latest } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { return unsupported(); }

export const permission: typeof Contract.permission = { get: reject, request: reject };
export const current: typeof Contract.current = reject;
export const watch: typeof Contract.watch = opts => latest(reject, opts?.signal);

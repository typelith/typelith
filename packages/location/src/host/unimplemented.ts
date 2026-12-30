import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const getPermission: typeof Contract.getPermission = reject;
export const requestForeground: typeof Contract.requestForeground = reject;
export const current: typeof Contract.current = reject;
export const watch: typeof Contract.watch = reject;

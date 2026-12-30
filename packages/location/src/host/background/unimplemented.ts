import type * as Contract from "../../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const requestBackground: typeof Contract.requestBackground = reject;
export const watchBackground: typeof Contract.watchBackground = reject;
export const monitor: typeof Contract.monitor = reject;
export const crossings: typeof Contract.crossings = reject;

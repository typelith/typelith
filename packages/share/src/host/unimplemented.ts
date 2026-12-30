import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const canShare: typeof Contract.canShare = () => false;
export const prepare: typeof Contract.prepare = reject;
export const share: typeof Contract.share = reject;

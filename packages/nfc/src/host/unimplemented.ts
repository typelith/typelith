import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
async function reject(): Promise<never> { return fail(); }

export const readingAvailable: typeof Contract.readingAvailable = reject;
export const openSession: typeof Contract.openSession = reject;
export const writeNdef: typeof Contract.writeNdef = reject;

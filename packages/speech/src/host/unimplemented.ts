import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const listVoices: typeof Contract.listVoices = reject;
export const speak: typeof Contract.speak = reject;

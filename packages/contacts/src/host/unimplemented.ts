import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }

export const pickContact: typeof Contract.pickContact = reject;
export const pickPhone: typeof Contract.pickPhone = reject;
export const pickEmail: typeof Contract.pickEmail = reject;

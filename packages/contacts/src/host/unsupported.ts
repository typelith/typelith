import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const pickContact: typeof Contract.pickContact = reject;
export const pickPhone: typeof Contract.pickPhone = reject;
export const pickEmail: typeof Contract.pickEmail = reject;

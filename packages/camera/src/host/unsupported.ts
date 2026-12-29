import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/core-types";

async function reject(): Promise<never> { return unsupported(); }

export const getPermission: typeof Contract.getPermission = reject;
export const open: typeof Contract.open = reject;

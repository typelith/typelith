import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/core-types";

async function reject(): Promise<never> { return unsupported(); }

export const status: typeof Contract.status = reject;
export const authenticate: typeof Contract.authenticate = reject;

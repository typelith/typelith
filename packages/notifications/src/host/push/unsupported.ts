import type * as Contract from "../../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";

async function reject(): Promise<never> { return unsupported(); }

export const register: typeof Contract.register = reject;
export const unregister: typeof Contract.unregister = reject;

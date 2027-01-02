import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
export async function open(): Promise<never> { return unsupported(); }

open satisfies typeof Contract.open;

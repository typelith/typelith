import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
export async function registerShortcut(): Promise<never> { return unsupported(); }

registerShortcut satisfies typeof Contract.registerShortcut;

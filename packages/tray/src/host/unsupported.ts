import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/capability-types";
export async function createTray(): Promise<never> { return unsupported(); }

createTray satisfies typeof Contract.createTray;

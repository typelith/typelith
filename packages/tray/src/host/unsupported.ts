import type * as Contract from "../contract.d.ts";
import { unsupported } from "@lapisui/core-types";
export async function createTray(): Promise<never> { return unsupported(); }

createTray satisfies typeof Contract.createTray;

import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
export async function createTray(): Promise<never> { return fail(); }

createTray satisfies typeof Contract.createTray;

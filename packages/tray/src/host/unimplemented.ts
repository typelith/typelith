import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
export async function open(): Promise<never> { return fail(); }

open satisfies typeof Contract.open;

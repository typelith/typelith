import type * as Contract from "../contract.d.ts";
import { PlatformError } from "@lapisui/capability-types";

function fail(): never { throw new PlatformError("NOT_IMPLEMENTED"); }
async function reject(): Promise<never> { return fail(); }

export const products: typeof Contract.products = reject;
export const purchase: typeof Contract.purchase = reject;
export const updates: typeof Contract.updates = fail;
export const currentEntitlements: typeof Contract.currentEntitlements = fail;
export const unfinished: typeof Contract.unfinished = fail;
export const sync: typeof Contract.sync = reject;
export const beginRefundRequest: typeof Contract.beginRefundRequest = reject;

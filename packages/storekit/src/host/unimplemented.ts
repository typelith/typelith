import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queued } from "@lapisui/capability-types/feed";

async function reject(): Promise<never> { throw new PlatformError("NOT_IMPLEMENTED"); }
function feed<T>(opts?: { signal?: AbortSignal }): Feed<T> { return queued<T>(reject, opts?.signal); }

export const products: typeof Contract.products = reject;
export const purchase: typeof Contract.purchase = reject;
export const updates: typeof Contract.updates = feed;
export const entitlements: typeof Contract.entitlements = reject;
export const unfinished: typeof Contract.unfinished = feed;
export const sync: typeof Contract.sync = reject;
export const requestRefund: typeof Contract.requestRefund = reject;

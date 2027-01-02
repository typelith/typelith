import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { StoreProduct, StoreTransaction, VerificationResult, PurchaseOptions, PromotionalOffer } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const products: typeof Contract.products = host.products;
export const purchase: typeof Contract.purchase = host.purchase;
export const updates: typeof Contract.updates = host.updates;
export const entitlements: typeof Contract.entitlements = host.entitlements;
export const unfinished: typeof Contract.unfinished = host.unfinished;
export const sync: typeof Contract.sync = host.sync;
export const requestRefund: typeof Contract.requestRefund = host.requestRefund;

import type * as Contract from "./contract.d.ts";
import * as host from "#host";

export type { BillingClient, BillingResult, PricingPhase, SubscriptionOfferDetails, ProductDetails, PlayPurchase, ProductType, BillingFlowOptions, PurchasesUpdate } from "./contract.d.ts";
export { PlatformError, type Lease, type Source, type Feed } from "@lapisui/capability-types";
export const createBillingClient: typeof Contract.createBillingClient = host.createBillingClient;

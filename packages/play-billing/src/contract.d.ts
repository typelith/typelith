import type { Feed, Lease } from "@lapisui/capability-types";

// Android BillingClient 9.x only. Other hosts, including browsers, are unsupported.
// Not implemented yet: the Android host rejects createBillingClient with NOT_IMPLEMENTED (UNSUPPORTED_OS on a device without the
// Play Store). The other platforms have no Google Play Billing: UNSUPPORTED_OS.
export type ProductType = "inapp" | "subs";
export interface BillingResult { responseCode: number; debugMessage: string }
export interface PricingPhase {
  formattedPrice: string;
  priceMicros: bigint;
  currencyCode: string;
  billingPeriod: string;
  billingCycleCount: number;
}
export interface SubscriptionOfferDetails {
  basePlanId: string;
  offerId: string | null;
  offerToken: string;
  pricingPhases: readonly PricingPhase[];
}
interface Product {
  productId: string;
  title: string;
  description: string;
}
export type ProductDetails = Product & (
  | { productType: "subs"; subscriptionOfferDetails: readonly SubscriptionOfferDetails[] }
  | { productType: "inapp"; oneTimePurchaseOfferDetails: readonly {
      formattedPrice: string; priceMicros: bigint; currencyCode: string; offerToken: string;
    }[] }
);
export interface PlayPurchase {
  products: readonly string[];
  purchaseToken: string;
  purchaseTime: number;
  state: "pending" | "purchased" | "unspecified";
  acknowledged: boolean;
  quantity: number;
  signature: string;
  originalJson: string;
}
export type BillingFlowOptions = { obfuscatedAccountId?: string } & (
  | { product: Extract<ProductDetails, { productType: "inapp" }>; offerToken?: string }
  | { product: Extract<ProductDetails, { productType: "subs" }>; offerToken: string;
      replacement?: {
        oldPurchaseToken: string;
        mode: "with-time-proration" | "charge-prorated-price" | "without-proration" | "charge-full-price" | "deferred";
      } }
);
export interface PurchasesUpdate {
  result: BillingResult;
  purchases: readonly PlayPurchase[];
}
export interface BillingClient extends Lease {
  /** Enable pending purchases and automatic reconnect. Reconcile after reconnect and resume. */
  connect(): Promise<BillingResult>;
  queryProducts(type: ProductType, ids: readonly string[]): Promise<{
    result: BillingResult;
    products: readonly ProductDetails[];
    unfetched: readonly { productId: string; statusCode: number }[];
  }>;
  queryPurchases(type: ProductType): Promise<PurchasesUpdate>;
  /** Launch acceptance only. Wait for purchasesUpdated or reconciliation. */
  launchBillingFlow(options: BillingFlowOptions): Promise<BillingResult>;
  purchasesUpdated(): Feed<PurchasesUpdate>;
  /** Verify and fulfil first, then acknowledge or consume within three days of purchased, never pending. */
  acknowledgePurchase(purchaseToken: string): Promise<BillingResult>;
  consume(purchaseToken: string): Promise<BillingResult>;
}
export declare function createBillingClient(): Promise<BillingClient>;

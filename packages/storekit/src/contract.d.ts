import type { Feed } from "@lapisui/capability-types";

// StoreKit 2, implemented on macOS only. iOS rejects with NOT_IMPLEMENTED; other platforms and the Web reject with
// UNSUPPORTED_OS. There is no other checkout fallback.
export interface StoreProduct {
  id: string;
  displayName: string;
  description: string;
  displayPrice: string;
  type: "consumable" | "non-consumable" | "auto-renewable" | "non-renewable";
  subscriptionGroupId: string | null;
}
export interface StoreTransaction {
  id: bigint;
  originalId: bigint;
  productId: string;
  signedTransaction: string; // JWS
  purchaseDate: number;
  expirationDate: number | null;
  revocationDate: number | null;
  /** Call after durable entitlement delivery. */
  finish(): Promise<void>;
}
export type VerificationResult =
  | { verified: true; transaction: StoreTransaction }
  | { verified: false; signedTransaction: string; reason: string };
export type PurchaseResult =
  | { type: "success"; result: VerificationResult }
  | { type: "pending" | "cancelled" };
export interface PromotionalOffer {
  offerId: string;
  keyId: string;
  nonce: string;
  signature: Uint8Array;
  timestamp: number;
}
export interface PurchaseOptions {
  /** The scene or window to confirm in. macOS rejects it with NOT_IMPLEMENTED, as it does promotional offers and refund requests. */
  confirmIn?: string;
  appAccountToken?: string;
  quantity?: number;
  promotionalOffer?: PromotionalOffer;
}

export declare function products(identifiers: readonly string[]): Promise<readonly StoreProduct[]>;
export declare function purchase(productId: string, options?: PurchaseOptions): Promise<PurchaseResult>;
/** Subscribe at app startup. Closing a cursor cancels its pending Swift next(). */
export declare function updates(): Feed<VerificationResult>;
export declare function currentEntitlements(): Feed<VerificationResult>;
export declare function unfinished(): Feed<VerificationResult>;
export declare function sync(): Promise<void>;
export declare function beginRefundRequest(transactionId: bigint, sceneId: string): Promise<"success" | "userCancelled">;

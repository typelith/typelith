// macOS @lapisui/storekit: StoreKit 2, which only Swift can call, through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh).
// The program needs an App Store record for anything to be on sale; without one products() is empty. sync() and purchase() may show the
// system's account dialog. No window is handed to the framework, so confirmIn and refund requests are not implemented, nor are promotional offers.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { objcError } from "@lapisui/capability-types/objc";
import { execPath } from "lith:process";
import * as SK from "../gen/macos.gen.js";

/** NSUserCancelledError, with which a sequence that is closed ends */
const CANCELLED = 3072;

function inBundle(): void {
  // the store knows a program by its bundle: outside one its agent refuses the connection
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "StoreKit needs an application bundle");
}
const refused = (error: unknown): PlatformError =>
  objcError(error, e => new PlatformError(e.domain === "NSCocoaErrorDomain" && e.code === CANCELLED ? "USER_CANCELLED" : "INTERNAL", e.message));

const TYPES: Readonly<Record<string, Contract.StoreProduct["type"] | undefined>> = {
  "Consumable": "consumable", "Non-Consumable": "non-consumable",
  "Auto-Renewable Subscription": "auto-renewable", "Non-Renewing Subscription": "non-renewable",
};

function groupOf(p: SK.Product): string | null {
  using info = p.subscription;
  return info?.subscriptionGroupID ?? null;
}

export async function products(identifiers: readonly string[]): Promise<readonly Contract.StoreProduct[]> {
  inBundle();
  const out: Contract.StoreProduct[] = [];
  for (const product of await SK.Product.products(identifiers).catch((e: unknown) => { throw refused(e); })) {
    using p = product;
    const { rawValue } = p.type_, type = TYPES[rawValue];
    if (type === undefined) throw new PlatformError("INTERNAL", `a product of the unknown type ${rawValue}`);
    out.push({ id: p.id, displayName: p.displayName, description: p.description, displayPrice: p.displayPrice, type, subscriptionGroupId: groupOf(p) });
  }
  return out;
}
products satisfies typeof Contract.products;

function verification(value: SK.VerificationResult_Transaction): Contract.VerificationResult {
  const signedTransaction = SK.VerificationResult_Transaction_jwsRepresentation(value);
  if (value.kind === "unverified") return { verified: false, signedTransaction, reason: value._1.kind };
  const t = value._0, expires = t.expirationDate, revoked = t.revocationDate;
  return { verified: true, transaction: {
    id: t.id, originalId: t.originalID, productId: t.productID, signedTransaction,
    purchaseDate: t.purchaseDate * 1000,
    expirationDate: expires === null ? null : expires * 1000,
    revocationDate: revoked === null ? null : revoked * 1000,
    finish: () => t.finish(),
  } };
}

export async function purchase(productId: string, options?: Contract.PurchaseOptions): Promise<Contract.PurchaseResult> {
  inBundle();
  if (options?.confirmIn !== undefined || options?.promotionalOffer !== undefined) throw new PlatformError("NOT_IMPLEMENTED", "confirmIn and promotional offers");
  try {
    const [product] = await SK.Product.products([productId]);
    if (product === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `no product ${productId}`);
    const chosen: SK.Product_PurchaseOption[] = [];
    if (options?.appAccountToken !== undefined) chosen.push(SK.Product_PurchaseOption.appAccountToken(options.appAccountToken));
    if (options?.quantity !== undefined) chosen.push(SK.Product_PurchaseOption.quantity(options.quantity));
    const done = await product.purchase(chosen);
    return done.kind === "success" ? { type: "success", result: verification(done._0) }
      : { type: done.kind === "pending" ? "pending" : "cancelled" };
  } catch (error) { throw refused(error); }
}
purchase satisfies typeof Contract.purchase;

/** The framework's sequence as a Feed: closing it cancels the pending next(). */
function feed(open: () => SK.Transaction_Transactions): Feed<Contract.VerificationResult> {
  inBundle();
  const cursor = open();
  const out = queuedFeed<Contract.VerificationResult>(async () => { cursor.close(); });
  void (async () => {
    try {
      for await (const v of cursor) out.push(verification(v));
      out.end();
      cursor.close();
    } catch (error) { out.fail(refused(error)); }
  })();
  return out;
}

export function updates(): Feed<Contract.VerificationResult> { return feed(() => SK.Transaction.updates); }
updates satisfies typeof Contract.updates;
export function currentEntitlements(): Feed<Contract.VerificationResult> { return feed(() => SK.Transaction.currentEntitlements); }
currentEntitlements satisfies typeof Contract.currentEntitlements;
export function unfinished(): Feed<Contract.VerificationResult> { return feed(() => SK.Transaction.unfinished); }
unfinished satisfies typeof Contract.unfinished;

export async function sync(): Promise<void> {
  inBundle();
  await SK.AppStore.sync().catch((e: unknown) => { throw refused(e); });
}
sync satisfies typeof Contract.sync;

export async function beginRefundRequest(_transactionId: bigint, _sceneId: string): Promise<"success" | "userCancelled"> {
  throw new PlatformError("NOT_IMPLEMENTED", "a refund request needs a window");
}
beginRefundRequest satisfies typeof Contract.beginRefundRequest;

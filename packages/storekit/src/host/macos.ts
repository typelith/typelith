// macOS @lapisui/storekit: StoreKit 2 through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh) and
// @typelith/bindgen-darwin. The program needs an App Store record for anything to be on sale; without one products() is empty.
// sync() and purchase() may show the system's account dialog. No window is handed to the framework, so confirmIn and
// refund requests are not implemented, nor are promotional offers.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { execPath } from "lith:process";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as SK from "../gen/macos.gen.js";

let installed = false;
function install(): void {
  // the store knows a program by its bundle: outside one its agent refuses the connection
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "StoreKit needs an application bundle");
  if (!installed) { SK.installTransport(swiftTransport("StoreKit")); installed = true; }
}

const TYPES: Readonly<Record<string, Contract.StoreProduct["type"] | undefined>> = {
  "Consumable": "consumable", "Non-Consumable": "non-consumable",
  "Auto-Renewable Subscription": "auto-renewable", "Non-Renewing Subscription": "non-renewable",
};

async function groupOf(p: SK.Product): Promise<string | null> {
  await using info = p.subscription();
  return info?.subscriptionGroupID() ?? null;
}

export async function products(identifiers: readonly string[]): Promise<readonly Contract.StoreProduct[]> {
  install();
  const out: Contract.StoreProduct[] = [];
  for (const p of await SK.Product.products(identifiers)) {
    const type = TYPES[p.type().rawValue];
    if (type === undefined) throw new PlatformError("INTERNAL", `a product of the unknown type ${p.type().rawValue}`);
    out.push({ id: p.id(), displayName: p.displayName(), description: p.description(), displayPrice: p.displayPrice(), type,
      subscriptionGroupId: await groupOf(p) });
    await p.close();
  }
  return out;
}
products satisfies typeof Contract.products;

function verification(value: SK.VerificationResult_Transaction): Contract.VerificationResult {
  const signedTransaction = SK.VerificationResult_Transaction_jwsRepresentation(value);
  if (value.kind === "unverified") return { verified: false, signedTransaction, reason: value._1.kind };
  const t = value._0;
  const expires = t.expirationDate();
  const revoked = t.revocationDate();
  return { verified: true, transaction: {
    id: t.id(), originalId: t.originalID(), productId: t.productID(), signedTransaction,
    purchaseDate: t.purchaseDate() * 1000,
    expirationDate: expires === undefined ? null : expires * 1000,
    revocationDate: revoked === undefined ? null : revoked * 1000,
    finish: () => t.finish(),
  } };
}

export async function purchase(productId: string, options?: Contract.PurchaseOptions): Promise<Contract.PurchaseResult> {
  install();
  if (options?.confirmIn !== undefined || options?.promotionalOffer !== undefined) throw new PlatformError("NOT_IMPLEMENTED", "confirmIn and promotional offers");
  const found = await SK.Product.products([productId]);
  const product = found[0];
  if (product === undefined) throw new PlatformError("UNSUPPORTED_OPTION", `no product ${productId}`);
  const chosen: SK.Product_PurchaseOption[] = [];
  try {
    if (options?.appAccountToken !== undefined) chosen.push(SK.Product_PurchaseOption.appAccountToken(options.appAccountToken));
    if (options?.quantity !== undefined) chosen.push(SK.Product_PurchaseOption.quantity(BigInt(options.quantity)));
    const done = await product.purchase(chosen);
    return done.kind === "success" ? { type: "success", result: verification(done._0) }
      : { type: done.kind === "pending" ? "pending" : "cancelled" };
  } finally {
    for (const o of chosen) await o.close();
    for (const p of found) await p.close();
  }
}
purchase satisfies typeof Contract.purchase;

/** The framework's sequence as a Feed: closing it cancels the pending next(). */
function feed(open: () => SK.Transaction_Transactions): Feed<Contract.VerificationResult> {
  install();
  const cursor = open();
  const out = queuedFeed<Contract.VerificationResult>(() => cursor.close());
  void (async () => {
    try {
      for (let v = await cursor.next(); v !== undefined; v = await cursor.next()) out.push(verification(v));
      out.end();
      await cursor.close();
    } catch (error) { out.fail(error); }
  })();
  return out;
}

export function updates(): Feed<Contract.VerificationResult> { return feed(() => SK.Transaction.updates()); }
updates satisfies typeof Contract.updates;
export function currentEntitlements(): Feed<Contract.VerificationResult> { return feed(() => SK.Transaction.currentEntitlements()); }
currentEntitlements satisfies typeof Contract.currentEntitlements;
export function unfinished(): Feed<Contract.VerificationResult> { return feed(() => SK.Transaction.unfinished()); }
unfinished satisfies typeof Contract.unfinished;

export async function sync(): Promise<void> {
  install();
  await SK.AppStore.sync();
}
sync satisfies typeof Contract.sync;

export async function beginRefundRequest(_transactionId: bigint, _sceneId: string): Promise<"success" | "userCancelled"> {
  throw new PlatformError("NOT_IMPLEMENTED", "a refund request needs a window");
}
beginRefundRequest satisfies typeof Contract.beginRefundRequest;

import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

function makeTx(id) {
  return {
    id, originalID: id, productID: "pro", purchaseDate: 100, expirationDate: null, revocationDate: null,
    finished: 0, disposed: 0,
    async finish() { this.finished++; },
    close() { this.disposed++; },
    [Symbol.dispose]() { this.close(); },
  };
}

function makeCursor(items, state, wait) {
  let i = 0;
  let closed = false;
  let wake;
  return {
    close() {
      if (closed) return;
      closed = true;
      state.closed++;
      wake?.({ done: true, value: undefined });
      wake = undefined;
    },
    [Symbol.asyncIterator]() {
      return {
        async next() {
          if (i < items.length) return { done: false, value: items[i++] };
          if (closed || !wait) return { done: true, value: undefined };
          return new Promise(resolve => { wake = resolve; });
        },
      };
    },
  };
}

async function storekit(state) {
  return importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    "lith:process": `export const execPath = state.execPath;`,
    "@lapisui/capability-types/objc": `export const objcError = (e) => e;`,
    "../gen/macos.gen.js": `
      export const Product_PurchaseOption = {
        appAccountToken: v => ({ kind: "token", value: v, close() { state.disposedOptions++; }, [Symbol.dispose]() { this.close(); } }),
        quantity: v => ({ kind: "quantity", value: v, close() { state.disposedOptions++; }, [Symbol.dispose]() { this.close(); } }),
      };
      export const Product = {
        async products(ids) {
          return ids.map(id => ({
            id, displayName: id, description: "", displayPrice: "$1",
            type_: { rawValue: "Non-Consumable" }, subscription: null,
            async purchase() { if (state.purchaseError) throw state.purchaseError; return state.outcome; },
            close() { state.disposedProducts++; },
            [Symbol.dispose]() { this.close(); },
          }));
        },
      };
      export const VerificationResult_Transaction_jwsRepresentation = () => "jws";
      export const Transaction = {
        get updates() { state.opened++; return state.makeUpdates(); },
        get currentEntitlements() { state.opened++; return state.makeEntitlements(); },
        get unfinished() { state.opened++; return state.makeUnfinished(); },
      };
      export const AppStore = { async sync() {} };
    `,
  }, state);
}

function makeState(execPath, tx = makeTx(7n)) {
  const state = {
    execPath,
    outcome: { kind: "userCancelled" },
    purchaseError: null,
    opened: 0, closed: 0, disposedProducts: 0, disposedOptions: 0,
    makeUpdates: () => makeCursor([], state, true),
    makeEntitlements: () => makeCursor([{ kind: "verified", _0: tx }], state, false),
    makeUnfinished: () => makeCursor([], state, true),
  };
  return state;
}

test("purchase returns VerificationResult on success, pending, and null on user cancel", async () => {
  const tx = makeTx(7n);
  const state = makeState("/App.app/Contents/MacOS/App", tx);
  const host = await storekit(state);
  assert.equal(await host.purchase("pro"), null);
  state.outcome = { kind: "pending" };
  assert.equal(await host.purchase("pro"), "pending");
  state.outcome = { kind: "success", _0: { kind: "verified", _0: tx } };
  const bought = await host.purchase("pro");
  assert.equal(bought.verified, true);
  assert.equal(bought.transaction.id, 7n);

  const list = await host.entitlements();
  assert.equal(list.length, 1);
  assert.equal(list[0].verified, true);
  assert.equal(list[0].transaction.productId, "pro");
  assert.equal(state.closed, 1);

  await assert.rejects(host.requestRefund(7n), { code: "NOT_IMPLEMENTED" });
});

test("purchase disposes product and options on success and error, and unverified results dispose their transaction", async () => {
  const unverifiedTx = makeTx(8n);
  const verifiedTx = makeTx(9n);
  const state = makeState("/App.app/Contents/MacOS/App", verifiedTx);
  const host = await storekit(state);
  state.outcome = { kind: "success", _0: { kind: "unverified", _0: unverifiedTx, _1: { kind: "invalidSignature" } } };
  const bad = await host.purchase("pro", { appAccountToken: "00000000-0000-0000-0000-000000000000", quantity: 2 });
  assert.equal(bad.verified, false);
  assert.equal(state.disposedProducts, 1);
  assert.equal(state.disposedOptions, 2);
  assert.equal(unverifiedTx.disposed, 1);

  state.outcome = { kind: "success", _0: { kind: "verified", _0: verifiedTx } };
  const ok = await host.purchase("pro", { quantity: 1 });
  assert.equal(ok.verified, true);
  assert.equal(state.disposedProducts, 2);
  assert.equal(state.disposedOptions, 3);
  assert.equal(verifiedTx.disposed, 0, "verified transaction stays open for finish()");

  state.purchaseError = new Error("store failed");
  await assert.rejects(host.purchase("pro", { appAccountToken: "00000000-0000-0000-0000-000000000000", quantity: 3 }));
  assert.equal(state.disposedProducts, 3);
  assert.equal(state.disposedOptions, 5);
});

test("updates and unfinished throw BUNDLE_REQUIRED at first read and end on abort", async () => {
  const looseState = makeState("/usr/local/bin/loose");
  const loose = await storekit(looseState);
  for (const open of [loose.updates, loose.unfinished]) {
    const feed = open();
    await assert.rejects(feed[Symbol.asyncIterator]().next(), { code: "BUNDLE_REQUIRED" });
  }
  assert.equal(looseState.opened, 0);

  const bundledState = makeState("/App.app/Contents/MacOS/App");
  const bundled = await storekit(bundledState);
  const pre = bundled.updates({ signal: AbortSignal.abort() });
  assert.equal((await pre[Symbol.asyncIterator]().next()).done, true);
  assert.equal(bundledState.opened, 0, "pre-aborted feed opens no cursor");

  const caller = new AbortController();
  const feed = bundled.updates({ signal: caller.signal });
  const waiting = feed[Symbol.asyncIterator]().next();
  caller.abort();
  assert.equal((await waiting).done, true);
  assert.equal(bundledState.closed, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

test("on Windows an aborted keepAwake was closed by the program, not revoked by the system", async () => {
  const source = new URL("../src/host/power/windows.ts", import.meta.url), state = { closed: 0 };
  const { keepAwake } = await importWithStubs(source, {
    "@typelith/bindgen-windows/win32": `const none = () => {}; export const NativeBlock = { of: () => ({ address: 1n, free() {} }) }, lastError = () => 0, wide = none, writePointer = none, writeU32 = none, readU32 = () => 0;`,
    "../../gen/windows.gen.js": `
      const one = () => 1, field = { offset: 0 };
      export const GetSystemPowerStatus = one, PowerClearRequest = one, PowerSetRequest = one, PowerCreateRequest = () => 5n, CloseHandle = () => { state.closed++; return 1; };
      export const POWER_REQUEST_TYPE = {}, SYSTEM_POWER_STATUS = {}, REASON_CONTEXT = { size: 32, fields: { Version: field, Flags: field, Reason: field } };`,
    "../../gen/windows-power.gen.js": `export const PowerManager = {};`,
  }, state);
  const caller = new AbortController();
  const lease = await keepAwake({ signal: caller.signal });
  caller.abort();
  await lease.close();
  assert.equal(await lease.released, "closed");
  assert.equal(state.closed, 1);

  const direct = await keepAwake();
  await direct.close();
  assert.equal(await direct.released, "closed");
  assert.equal(state.closed, 2);
});

test("on Windows a failed look at the network in a change callback is dropped, not left unhandled", async () => {
  const state = { broken: false, unsubscribed: 0 };
  const { watch } = await importWithStubs(new URL("../src/host/network/windows.ts", import.meta.url), {
    "../../gen/windows-network.gen.js": `
      export const NetworkConnectivityLevel = { None: 0, LocalAccess: 1, ConstrainedInternetAccess: 2, InternetAccess: 3 };
      export const NetworkCostType = { Unknown: 0, Unrestricted: 1, Fixed: 2, Variable: 3 };
      export const NetworkInformation = {
        getInternetConnectionProfile() { if (state.broken) throw new Error("gone"); return null; },
        onNetworkStatusChanged(changed) { state.changed = changed; return { close() { state.unsubscribed++; }, [Symbol.dispose]() { this.close(); } }; },
      };`,
    "@lapisui/capability-types/feed": `export const aborted = s => new Promise(r => s.addEventListener("abort", r, { once: true })); export const latest = start => { const abort = new AbortController(); state.seen = []; void start(value => state.seen.push(value), abort.signal); return { close: () => abort.abort() }; };`,
    "./others.js": `export const nameOf = () => null, others = () => () => {};`,
  }, state);
  const feed = watch();
  await new Promise(resolve => setImmediate(resolve));
  state.broken = true;
  state.changed(null);
  assert.equal(state.seen.length, 1);
  feed.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.unsubscribed, 1);
});

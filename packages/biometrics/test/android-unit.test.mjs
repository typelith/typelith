// @lapisui/biometrics on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { androidHost } from "../../bindgen-android/test-support/host.mjs";
import {
  BIOMETRIC_ERROR_HW_UNAVAILABLE, BIOMETRIC_ERROR_NONE_ENROLLED, BIOMETRIC_ERROR_NO_HARDWARE, BIOMETRIC_SUCCESS,
  ERROR_CANCELED, ERROR_HW_NOT_PRESENT, ERROR_LOCKOUT, ERROR_NEGATIVE_BUTTON, ERROR_USER_CANCELED,
  outcomeOfError, statusOf,
} from "../src/host/android-map.ts";

test("BiometricManager status and BiometricPrompt error mapping", () => {
  assert.equal(statusOf(BIOMETRIC_SUCCESS), "available");
  assert.equal(statusOf(BIOMETRIC_ERROR_NONE_ENROLLED), "not-enrolled");
  assert.equal(statusOf(BIOMETRIC_ERROR_NO_HARDWARE), "unavailable");
  assert.equal(statusOf(BIOMETRIC_ERROR_HW_UNAVAILABLE), "unavailable");
  assert.equal(outcomeOfError(ERROR_USER_CANCELED), null);
  assert.equal(outcomeOfError(ERROR_CANCELED), null);
  assert.equal(outcomeOfError(ERROR_NEGATIVE_BUTTON), null);
  assert.equal(outcomeOfError(ERROR_LOCKOUT), "locked");
  assert.equal(outcomeOfError(ERROR_HW_NOT_PRESENT), "hardware-unavailable");
  assert.equal(outcomeOfError(14), "hardware-unavailable"); // no screen lock to fall back on (API 29)
  assert.equal(outcomeOfError(99), false);
});

test("biometrics host queries status and drives BiometricPrompt outcomes", async () => {
  const { host, fixture } = await androidHost(new URL("../src/host/android.ts?test=prompt", import.meta.url), `
    const disp = (o = {}) => ({ ...o, close() {}, [Symbol.dispose]() {} });
    export const state = { canAuth: 0, mode: "ok", neg: null };
    export const application = () => ({});
    export const activity = () => null;
    export const systemService = () => disp({ as: () => ({ canAuthenticate: () => state.canAuth }) });
    export class Context { getMainExecutor() { return disp(); } close() {} [Symbol.dispose]() {} }
    export class BiometricManager { constructor(o) { this._o = o; } canAuthenticate() { return this._o.canAuthenticate(); } close() {} [Symbol.dispose]() {} }
    export const CancellationSignal = { create: () => disp() };
    export const DialogInterface_OnClickListener = { implement: m => { state.neg = m; return disp({ m, ref() { return this; } }); } };
    export const BiometricPrompt_Builder = {
      create: () => {
        const b = disp({
          setTitle() { return b; },
          setNegativeButton() { return b; },
          setDeviceCredentialAllowed() { return b; },
          build: () => disp({
            authenticate(_cancel, _exec, cb) {
              queueMicrotask(() => {
                if (state.mode === "ok") cb.def.methods.onAuthenticationSucceeded.call(disp(), disp());
                else if (state.mode === "neg") state.neg.onClick(disp(), -2);
                else cb.def.methods.onAuthenticationError.call(disp(), state.mode, null);
              });
            },
          }),
        });
        return b;
      },
    };
  `);
  assert.equal(await host.status(), "available");
  fixture.state.canAuth = 11;
  assert.equal(await host.status(), "not-enrolled");
  await assert.rejects(host.authenticate({ reason: "" }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(await host.authenticate({ reason: "Unlock" }), true);
  fixture.state.mode = "neg";
  assert.equal(await host.authenticate({ reason: "Unlock" }), null);
  fixture.state.mode = ERROR_LOCKOUT;
  await assert.rejects(host.authenticate({ reason: "Unlock" }), { code: "LOCKED" });
  fixture.state.mode = 99;
  assert.equal(await host.authenticate({ reason: "Unlock" }), false);
  fixture.state.mode = 12;
  await assert.rejects(host.authenticate({ reason: "Unlock" }), { code: "HARDWARE_UNAVAILABLE" });
});

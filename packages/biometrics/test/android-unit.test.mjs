// @lapisui/biometrics on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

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
  assert.equal(outcomeOfError(ERROR_USER_CANCELED), "cancelled");
  assert.equal(outcomeOfError(ERROR_CANCELED), "cancelled");
  assert.equal(outcomeOfError(ERROR_NEGATIVE_BUTTON), "cancelled");
  assert.equal(outcomeOfError(ERROR_LOCKOUT), "locked-out");
  assert.equal(outcomeOfError(ERROR_HW_NOT_PRESENT), "hardware-unavailable");
  assert.equal(outcomeOfError(14), "hardware-unavailable"); // no screen lock to fall back on (API 29)
});

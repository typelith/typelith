// @lapisui/app on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { measurementOf, sameLocale } from "../src/host/android-map.ts";

test("measurement systems and locale comparison", () => {
  assert.deepEqual(["US", "GB", "DE", "LR", ""].map(measurementOf), ["us", "uk", "metric", "us", null]);
  const l = { language: "en-US", timeZone: "UTC", hour24: false, measurementSystem: "us" };
  assert.ok(sameLocale(l, { ...l }) && !sameLocale(l, { ...l, hour24: true }) && !sameLocale(l, { ...l, timeZone: "Asia/Tokyo" }));
});

// @lapisui/browser on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { colorOf, validateState } from "../src/host/android-map.ts";

test("CSS colors and OAuth state validation", () => {
  assert.equal(colorOf("#336699"), 0xff336699 | 0);
  assert.equal(colorOf("#fff"), -1);
  assert.equal(colorOf("#000"), 0xff000000 | 0);
  assert.throws(() => colorOf("red"), { code: "UNSUPPORTED_OPTION" });
  assert.equal(validateState("lithauth://callback?code=1&state=abc", "abc"), true);
  assert.equal(validateState("lithauth://callback?code=1&state=wrong", "abc"), false);
  assert.equal(validateState("lithauth://callback?state=abc&state=abc", "abc"), false);
});

// @lapisui/shortcut on Android, what needs no device: the mappings and the host over calls that the test answers.
import { test } from "node:test";
import assert from "node:assert/strict";

import { META_ALT_ON, META_CTRL_ON, META_META_ON, META_SHIFT_ON, parseAndroidAccelerator } from "../src/host/android-map.ts";

test("parseAndroidAccelerator maps modifiers and keys accurately", () => {
  assert.deepEqual(parseAndroidAccelerator("Ctrl+K"), { keyCode: 39, metaState: META_CTRL_ON });
  assert.deepEqual(parseAndroidAccelerator("Meta+Shift+P"), { keyCode: 44, metaState: META_META_ON | META_SHIFT_ON });
  assert.deepEqual(parseAndroidAccelerator("Alt+Space"), { keyCode: 62, metaState: META_ALT_ON });
  assert.deepEqual(parseAndroidAccelerator("F5"), { keyCode: 135, metaState: 0 });
  assert.throws(() => parseAndroidAccelerator("Ctrl+Ctrl+A"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl+UnknownKey"), { code: "UNSUPPORTED_OPTION" });
  assert.deepEqual(parseAndroidAccelerator("Cmd+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Command+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Super+K"), { keyCode: 39, metaState: META_META_ON });
  assert.deepEqual(parseAndroidAccelerator("Control+K"), { keyCode: 39, metaState: META_CTRL_ON });
  assert.throws(() => parseAndroidAccelerator("Option+K"), { code: "UNSUPPORTED_OPTION" });
  assert.throws(() => parseAndroidAccelerator("Ctrl++"), { code: "UNSUPPORTED_OPTION" });
});

// `authenticationRequired` of a button, the parts every platform shares (Android itself: android-lock.test.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { shownActions } from "../src/host/actions.ts";

const open = { id: "open", title: "Open" }, allow = { id: "allow", title: "Allow", authenticationRequired: true };

test("a button that needs the unlock is shown only where the platform asks for it", () => {
  const notice = { id: "n", title: "t", actions: [allow, open, { ...open, id: "b", authenticationRequired: false }] };
  assert.deepEqual(shownActions(notice, true).map(a => a.id), ["allow", "open", "b"]);
  assert.deepEqual(shownActions(notice, false).map(a => a.id), ["open", "b"]);
  assert.deepEqual(shownActions({ id: "n", title: "t" }, true), []);
});

test("a reply field with authentication is refused on every platform", () => {
  const notice = { id: "n", title: "t", actions: [{ ...allow, replyPlaceholder: "say" }] };
  for (const can of [true, false]) assert.throws(() => shownActions(notice, can), { code: "UNSUPPORTED_OPTION" });
});

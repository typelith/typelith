import { test } from "node:test";
import assert from "node:assert/strict";
import { open, signIn } from "../src/host/web.ts";

const uri = "https://app.example/callback";
const options = {
  state: "expected", redirect: { kind: "fixed", uri },
  authorizationUrl(redirect) {
    assert.equal(redirect, uri);
    return "https://provider.example/login?state=expected";
  },
};
function setup() {
  const child = {
    location: { replace(href) { this.href = href; } },
    close() { this.closed = true; },
  };
  globalThis.window = { location: new URL(uri), open: () => child };
  return child;
}

test("external fallback is explicit and reports popup blocking", async () => {
  const child = setup();
  await assert.rejects(open(uri), { code: "UNSUPPORTED_OS" });
  assert.equal(await open(uri, { fallback: "external" }), "external");
  assert.equal(child.opener, null);
  window.open = () => null;
  await assert.rejects(open(uri, { fallback: "external" }), { code: "PERMISSION_DENIED" });
});

test("fixed callback checks state and closes popup", async () => {
  for (const state of ["expected", "wrong", "expected&state=wrong"]) {
    const child = setup();
    const pending = signIn(options);
    const url = uri + "?code=demo&state=" + state;
    child.location.href = url;
    if (state === "expected") assert.equal(await pending, url);
    else await assert.rejects(pending, { code: "SYSTEM_POLICY" });
    assert.equal(child.closed, true);
  }
});

test("required private mode and loopback fail before navigation, abort closes", async () => {
  const child = setup();
  for (const extra of [{ ephemeral: "require" }, { redirect: { kind: "loopback", path: "/" } }]) {
    await assert.rejects(signIn({ ...options, ...extra }), { code: "UNSUPPORTED_OPTION" });
  }
  assert.equal(child.location.href, undefined);
  const controller = new AbortController();
  const pending = signIn({ ...options, signal: controller.signal });
  controller.abort();
  assert.equal(await pending, null);
  assert.equal(child.closed, true);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createWebView } from "../src/host/web.ts";

const options = { url: "https://site.test/a", surfaceId: "surface" };
function setup() {
  const calls = [];
  const frame = Object.assign(new EventTarget(), {
    contentWindow: { postMessage(...args) { calls.push(args); } },
    remove() { this.removed = true; },
  });
  globalThis.document = { createElement(name) { assert.equal(name, "iframe"); return frame; } };
  return { frame, calls };
}
test("no bridge by default, invalid navigation and wildcard or opaque origins rejected", async () => {
  const { frame, calls } = setup();
  const handle = await createWebView(options);
  assert.equal(handle.view.element, frame);
  frame.dispatchEvent(new Event("load"));
  assert.deepEqual(calls, []);
  await assert.rejects(handle.navigate("javascript:void(0)"), { code: "SYSTEM_POLICY" });
  assert.equal(frame.src, options.url);
  await handle.close();
  assert.equal(frame.removed, true);
  for (const origin of ["*", "data:,abc", "https://site.test/path", "https://user@site.test"]) {
    await assert.rejects(createWebView({ ...options, allowedOrigins: [origin], onMessage: assert.fail }), { code: "SYSTEM_POLICY" });
  }
});

test("each main document gets an exact-origin port, bound messages and revocable replies", { timeout: 3000 }, async t => {
  const { frame, calls } = setup();
  const messages = [];
  const delivered = Promise.withResolvers();
  const handle = await createWebView({
    ...options, allowedOrigins: ["https://SITE.test:443"],
    onMessage(message) { messages.push(message); delivered.resolve(message); },
  });
  t.after(() => handle.close());
  frame.dispatchEvent(new Event("load"));
  const [{ binding }, origin, [port]] = calls[0];
  t.after(() => port.close());
  assert.equal(origin, "https://site.test");
  const data = Uint8Array.of(1);
  for (const invalid of [{ surfaceId: "other" }, { webViewId: "other" }, { navigationGeneration: -1 },
    { mainFrameOnly: false }, { canonicalOrigin: origin + ".invalid" }]) {
    port.postMessage({ binding: { ...binding, ...invalid }, data });
  }
  port.postMessage({ binding, data: "wrong" });
  port.postMessage({ binding, data });
  const message = await delivered.promise;
  assert.equal(messages.length, 1);
  assert.deepEqual(message.data, data);
  const response = once(port, "message");
  await message.reply(data);
  assert.deepEqual(await response, [{ binding, data }]);
  await handle.navigate("https://site.test/b");
  await assert.rejects(message.reply(data), { code: "SYSTEM_POLICY" });
  frame.dispatchEvent(new Event("load"));
  assert.ok(calls[1][0].binding.navigationGeneration > binding.navigationGeneration);
  calls[1][2][0].close();
  await handle[Symbol.asyncDispose]();
  await assert.rejects(handle.navigate(options.url), { code: "HARDWARE_UNAVAILABLE" });
});

test("a fragment navigation, which loads nothing, hands out a new port; a sandbox is set only when asked for", async t => {
  const { frame, calls } = setup();
  frame.setAttribute = (name, value) => { frame[`attr:${name}`] = value; };
  const handle = await createWebView({ ...options, allowedOrigins: ["https://site.test"], onMessage() {} });
  t.after(() => handle.close());
  assert.equal(frame["attr:sandbox"], undefined);
  frame.dispatchEvent(new Event("load"));
  await handle.navigate("https://site.test/a#x");
  assert.equal(calls.length, 2);
  assert.ok(calls[1][0].binding.navigationGeneration > calls[0][0].binding.navigationGeneration);
  for (const [, , [port]] of calls) port.close();
  await (await createWebView({ ...options, sandbox: "allow-scripts" })).close();
  assert.equal(frame["attr:sandbox"], "allow-scripts");
});

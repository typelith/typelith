import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { open } from "../src/host/web.ts";
import * as unimplemented from "../src/host/unimplemented.ts";
import * as unsupported from "../src/host/unsupported.ts";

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
  const view = await open(options);
  assert.equal(view.view.element, frame);
  frame.dispatchEvent(new Event("load"));
  assert.deepEqual(calls, []);
  await assert.rejects(view.navigate("javascript:void(0)"), { code: "SYSTEM_POLICY" });
  assert.equal(frame.src, options.url);
  await view.close();
  assert.equal(frame.removed, true);
  for (const origin of ["*", "data:,abc", "https://site.test/path", "https://user@site.test"]) {
    await assert.rejects(open({ ...options, allowedOrigins: [origin] }), { code: "SYSTEM_POLICY" });
  }
  await assert.rejects(unimplemented.open(options), { code: "NOT_IMPLEMENTED" });
  await assert.rejects(unsupported.open(options), { code: "UNSUPPORTED_OS" });
});

test("each main document gets an exact-origin port, bound messages and revocable replies", { timeout: 3000 }, async t => {
  const { frame, calls } = setup();
  const view = await open({ ...options, allowedOrigins: ["https://SITE.test:443"] });
  t.after(() => view.close());
  const feed = view.messages();
  t.after(() => feed.close());
  const iter = feed[Symbol.asyncIterator]();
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
  const first = await iter.next();
  assert.equal(first.done, false);
  const message = first.value;
  assert.deepEqual(message.data, data);
  const response = once(port, "message");
  await message.reply(data);
  assert.deepEqual(await response, [{ binding, data }]);
  await view.navigate("https://site.test/b");
  await assert.rejects(message.reply(data), { code: "SYSTEM_POLICY" });
  frame.dispatchEvent(new Event("load"));
  assert.ok(calls[1][0].binding.navigationGeneration > binding.navigationGeneration);
  calls[1][2][0].close();
  await view[Symbol.asyncDispose]();
  assert.deepEqual(await iter.next(), { done: true, value: undefined });
  assert.deepEqual(await view.messages()[Symbol.asyncIterator]().next(), { done: true, value: undefined });
  await assert.rejects(view.navigate(options.url), { code: "HARDWARE_UNAVAILABLE" });
});

test("messages({ signal }) ends on abort and pre-aborted signal ends immediately", { timeout: 3000 }, async t => {
  const { frame, calls } = setup();
  const view = await open({ ...options, allowedOrigins: ["https://site.test"] });
  t.after(() => view.close());
  const already = new AbortController();
  already.abort();
  assert.deepEqual(await view.messages({ signal: already.signal })[Symbol.asyncIterator]().next(), { done: true, value: undefined });

  const abort = new AbortController();
  const feed = view.messages({ signal: abort.signal });
  const other = view.messages();
  t.after(() => other.close());
  const iter = feed[Symbol.asyncIterator]();
  const otherIter = other[Symbol.asyncIterator]();
  frame.dispatchEvent(new Event("load"));
  const [{ binding }, , [port]] = calls[0];
  t.after(() => port.close());
  const pending = iter.next();
  abort.abort();
  assert.deepEqual(await pending, { done: true, value: undefined });
  const data = Uint8Array.of(9);
  port.postMessage({ binding, data });
  const second = await otherIter.next();
  assert.equal(second.done, false);
  assert.deepEqual(second.value.data, data);
  assert.deepEqual(await iter.next(), { done: true, value: undefined });
});

test("a fragment navigation, which loads nothing, hands out a new port; a sandbox is set only when asked for", async t => {
  const { frame, calls } = setup();
  frame.setAttribute = (name, value) => { frame[`attr:${name}`] = value; };
  const view = await open({ ...options, allowedOrigins: ["https://site.test"] });
  t.after(() => view.close());
  assert.equal(frame["attr:sandbox"], undefined);
  frame.dispatchEvent(new Event("load"));
  await view.navigate("https://site.test/a#x");
  assert.equal(calls.length, 2);
  assert.ok(calls[1][0].binding.navigationGeneration > calls[0][0].binding.navigationGeneration);
  for (const [, , [port]] of calls) port.close();
  await (await open({ ...options, sandbox: "allow-scripts" })).close();
  assert.equal(frame["attr:sandbox"], "allow-scripts");
});

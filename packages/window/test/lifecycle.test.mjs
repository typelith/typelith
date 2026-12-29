import test from "node:test";
import assert from "node:assert/strict";
import { events } from "../src/host/lifecycle.ts";

test("lifecycle events() serves concurrent next() readers FIFO and ends after closed", async () => {
  let listener;
  const fakeWindow = {
    observe(cb) {
      listener = cb;
      return () => { listener = undefined; };
    },
  };
  const feed = events(fakeWindow);
  const it = feed[Symbol.asyncIterator]();
  const p1 = it.next();
  const p2 = it.next();
  const p3 = it.next();
  listener({ type: "close-requested", defaultPrevented: false });
  listener({ type: "closed" });
  assert.equal((await p1).value.type, "close-requested");
  assert.equal((await p2).value.type, "closed");
  assert.equal((await p3).done, true);
  await feed.close();
});

import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import "../../host-node/src/ts-loader.mjs";

// Imported after the loader is in place, so that a bare `node --test` works too.
const { currentWindow } = await import("../src/host/native.ts");
// The built lapis, so this is the instance `@lapisui/core/window-runtime` (what ../src/host/native.ts imports) resolves to.
const { WindowLifecycle, surfaceOwners } = await import("../../lapis/dist/host/window/window-lifecycle.js");

test("veto is synchronous, async confirmation closes only its original surface", async () => {
  const first = new WindowLifecycle(), second = new WindowLifecycle();
  const context = new AsyncLocalStorage();
  surfaceOwners.context = context;
  let asked = 0, cancelled = 0, closed = 0;
  first.bind(() => { closed++; first.finish(); });
  second.bind(() => second.finish());
  try {
    const win = context.run({ lifecycle: first }, currentWindow);
    const stream = win.events()[Symbol.asyncIterator]();
    const pending = stream.next();
    const decision = Promise.withResolvers();
    win.onCloseRequested(async request => {
      asked++;
      request.preventDefault();
      if (await decision.promise) await win.close();
    });
    first.request(() => cancelled++);
    assert.equal(cancelled, 1);
    assert.equal(closed, 0);
    assert.equal((await pending).value.defaultPrevented, true);
    await context.run({ lifecycle: second }, async () => {
      decision.resolve(true);
      assert.equal((await stream.next()).value.type, "closed");
      assert.equal((await stream.next()).done, true);
      await win.close();
      assert.equal(second.mounted, true);
    });
    assert.deepEqual([asked, closed], [1, 1]);
  } finally { delete surfaceOwners.context; }
});

test("unsubscribe rearms default close and a detached feed ends immediately", async () => {
  const lifecycle = new WindowLifecycle();
  surfaceOwners.primary = { lifecycle };
  lifecycle.bind(() => lifecycle.finish());
  try {
    const win = currentWindow(), feed = win.events();
    const next = feed[Symbol.asyncIterator]().next();
    await feed.close();
    assert.equal((await next).done, true);
    const off = win.onCloseRequested(request => request.preventDefault());
    lifecycle.request(() => {});
    assert.equal(lifecycle.mounted, true);
    off();
    const stream = win.events()[Symbol.asyncIterator]();
    lifecycle.request(() => assert.fail("unexpected cancellation"));
    assert.equal((await stream.next()).value.type, "close-requested");
    assert.equal((await stream.next()).value.type, "closed");
    assert.equal(lifecycle.mounted, false);
  } finally { delete surfaceOwners.primary; }
});

test("window lifecycle events() serves concurrent next() readers FIFO", async () => {
  const lifecycle = new WindowLifecycle();
  surfaceOwners.primary = { lifecycle };
  lifecycle.bind(() => lifecycle.finish());
  try {
    const win = currentWindow();
    const feed = win.events();
    const it = feed[Symbol.asyncIterator]();
    const p1 = it.next();
    const p2 = it.next();
    const p3 = it.next();
    lifecycle.request(() => {});
    assert.equal((await p1).value.type, "close-requested");
    assert.equal((await p2).value.type, "closed");
    assert.equal((await p3).done, true);
  } finally { delete surfaceOwners.primary; }
});

test("focus, blur and resize reach the feed, a pending resize only once; the title reaches the platform", async () => {
  const lifecycle = new WindowLifecycle();
  surfaceOwners.primary = { lifecycle };
  const titles = [];
  lifecycle.bind(() => lifecycle.finish(), undefined, title => titles.push(title) > 0);
  try {
    const win = currentWindow();
    const stream = win.events()[Symbol.asyncIterator]();
    for (const type of ["blur", "resize", "resize", "focus", "resize"]) lifecycle.notify(type);
    await win.setTitle("会话 1");
    await win.close();
    const seen = [];
    for (let e = await stream.next(); !e.done; e = await stream.next()) seen.push(e.value.type);
    assert.deepEqual(seen, ["blur", "resize", "focus", "resize", "closed"]);
    assert.deepEqual(titles, ["会话 1"]);
  } finally { delete surfaceOwners.primary; }
});

test("a platform that takes no title says so", async () => {
  const lifecycle = new WindowLifecycle();
  surfaceOwners.primary = { lifecycle };
  lifecycle.bind(() => lifecycle.finish());
  try {
    await assert.rejects(currentWindow().setTitle("x"), { code: "NOT_IMPLEMENTED" });
  } finally { delete surfaceOwners.primary; }
});

test("an app that draws its own title bar asks the window; elsewhere it is told that it cannot", async () => {
  const lifecycle = new WindowLifecycle();
  surfaceOwners.primary = { lifecycle };
  const asked = [];
  let can = true;
  lifecycle.bind(() => lifecycle.finish(), undefined, undefined, undefined, ask => { asked.push(ask); return can; });
  try {
    const win = currentWindow();
    await win.setTitleBar("app");
    await win.beginMove();
    await win.minimize();
    await win.toggleMaximize();
    await win.showMenu();
    await win.setTitleBar("system");
    assert.deepEqual(asked, [1, 2, 3, 4, 5, 0]);
    can = false;
    await assert.rejects(win.setTitleBar("app"), { code: "UNSUPPORTED_OS" });
    lifecycle.bind(() => lifecycle.finish());
    await assert.rejects(win.beginMove(), { code: "UNSUPPORTED_OS" });
  } finally { delete surfaceOwners.primary; }
});

for (const platform of ["linux", "macos"]) test(platform + " passes the user action on and reports refusal", async () => {
  const { currentWindow: desktop } = await import("../src/host/" + platform + ".ts");
  const { currentWindow: ios } = await import("../src/host/unimplemented.ts");
  const lifecycle = new WindowLifecycle();
  surfaceOwners.primary = { lifecycle };
  const asked = [];
  let can = true;
  lifecycle.bind(() => lifecycle.finish(), undefined, undefined, action => { asked.push(action); return can; });
  try {
    const win = desktop();
    await win.activate({ activationToken: "t" });
    await win.activate({});
    await win.activate();
    assert.deepEqual(asked, [{ activationToken: "t" }, {}, undefined]);
    can = false;
    await assert.rejects(win.activate({}), { code: "UNSUPPORTED_OS" });
    await assert.rejects(ios().activate({}), { code: "NOT_IMPLEMENTED" }, "iOS and generic Darwin");
    const closing = lifecycle.closing;
    assert.equal(closing.aborted, false);
    await win.close();
    assert.equal(closing.aborted, true);
    await win[Symbol.asyncDispose]();
    await assert.rejects(win.activate({}), { code: "UNSUPPORTED_OS" });
  } finally { delete surfaceOwners.primary; }
});

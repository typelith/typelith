// Which clicks bring the window to the front (src/host/click.ts, Linux and Windows). packages/window/test/linux-activate.test.mjs does it on real desktops.
import assert from "node:assert/strict";
import { test } from "node:test";
import "../../host-node/src/ts-loader.mjs";

// The built lapis, so this is the instance `@lapisui/core/window-runtime` resolves to.
const { WindowLifecycle, surfaceOwners } = await import("../../lapis/dist/host/window/window-lifecycle.js");
const { clicked, hasWindow, manual, watchWindow } = await import("../src/host/click.ts");

function open() {
  const lifecycle = new WindowLifecycle(), asked = [];
  lifecycle.bind(() => lifecycle.finish(), undefined, undefined, action => asked.push(action) > 0);
  surfaceOwners.primary = { lifecycle };
  return { lifecycle, asked };
}

test("a click on the notice activates the window with its token; a button, or a program that handles clicks itself, does not", () => {
  clicked(null, {}); // no window: nothing to do
  const { asked } = open();
  try {
    clicked("allow", { activationToken: "a" });
    assert.deepEqual(asked, []);
    const feed = {};
    manual.add(feed);
    clicked(null, { activationToken: "b" });
    assert.deepEqual(asked, []);
    manual.delete(feed);
    clicked(null, { activationToken: "c" });
    clicked(null, {});
    assert.deepEqual(asked, [{ activationToken: "c" }, {}]);
  } finally { delete surfaceOwners.primary; }
});

test("the clicks are watched from the first notice of a window until it closes", () => {
  let closed = 0;
  const watch = () => watchWindow(() => { closed++; });
  watch();
  assert.equal(hasWindow(), false, "a program without a window");
  try {
    const { lifecycle } = open();
    watch();
    watch();
    assert.equal(hasWindow(), true);
    lifecycle.close();
    assert.deepEqual([hasWindow(), closed], [false, 1]);
    const next = open();
    watch();
    assert.equal(hasWindow(), true);
    next.lifecycle.close();
    assert.deepEqual([hasWindow(), closed], [false, 2]);
  } finally { delete surfaceOwners.primary; }
});

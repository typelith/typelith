// The parts of @lapisui/tray that need no desktop: the numbers of the Linux menu's items across updates, and the block an update travels in
// to the icon's thread on Windows. The trays themselves: linux.test.mjs, windows.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// linux-menu.ts writes through @typelith/bindgen-dbus, whose index binds native modules that exist only inside a lith build; its wire format does not.
const wire = new URL("../../bindgen-dbus/src/wire.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@typelith/bindgen-dbus" && context.parentURL?.includes("/tray/src/host/")) return { url: "data:text/javascript," + encodeURIComponent(`export * from ${JSON.stringify(wire)}; export class DBusError extends Error {}`), shortCircuit: true };
    return next(specifier, context);
  },
});
const { MenuModel } = await import("../src/host/linux-menu.ts");
const { decodeUpdate, encodeUpdate } = await import("../src/host/windows-tray-protocol.ts");

test("a menu item keeps its number across updates and no number is used twice", () => {
  const menu = new MenuModel(() => {});
  const numbers = (...keys) => { menu.set(keys.map(id => ({ id, title: id }))); return menu.entries.map(e => e.id); };
  assert.deepEqual(numbers("a", "b", "c"), [1, 2, 3]);
  assert.deepEqual(numbers("c", "d", "a"), [3, 4, 1]);
  assert.deepEqual(numbers("b", "a"), [5, 1], "b was gone: its old number stays unused");
  assert.deepEqual(new Set(numbers("a", "a", "a")).size, 3, "items that share an id");
  assert.equal(menu.revision, 4);
});

test("an update reaches the icon's thread as given, the icon's bytes included", () => {
  const icon = Uint8Array.from({ length: 300 }, (_, i) => i & 255);
  const menu = [{ id: "ä", title: "Größe 🙂", checked: true }, { id: "b", title: "", enabled: false }];
  const padded = new Uint8Array(8 + encodeUpdate({ icon, tooltip: "t", menu, menuOnLeftClick: true }).length);
  padded.set(encodeUpdate({ icon, tooltip: "t", menu, menuOnLeftClick: true }), 8);
  assert.deepEqual(decodeUpdate(padded.subarray(8)), { icon, tooltip: "t", menu, menuOnLeftClick: true });
  assert.deepEqual(decodeUpdate(encodeUpdate({ tooltip: "" })), { tooltip: "" }, "what is not named is not there");
});

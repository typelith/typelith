import assert from "node:assert/strict";
import { test } from "node:test";
import { PlatformError } from "@lapisui/capability-types";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { accepted, filterTypes } from "../src/host/macos-map.ts";

test("AppKit filters combine MIME, extension and wildcard types, or admit everything", () => {
  const resolve = (tag, value) => tag === "mime" ? value === "image/png" ? "png" : undefined : tag === "extension" ? "." + value : tag;
  const map = (...accept) => filterTypes(accept.map(accept => ({ accept })), resolve);
  assert.deepEqual(filterTypes(undefined, resolve), []);
  assert.deepEqual(map({ "IMAGE/PNG": [".png", "*.apng", "png8"] }, { "text/*": [] }), ["png", ".png", ".apng", ".png8", "text"]);
  assert.deepEqual(map({ "image/*": [], "video/*": [], "audio/*": [] }), ["image", "movie", "audio"]);
  assert.deepEqual(map({ "application/x-unknown": [".custom"] }), [".custom"]);
  for (const accept of [{ "application/x-unknown": [] }, { "application/*": [] }, { "*/*": [] }, { "image/png": ["*"] }]) {
    assert.deepEqual(map({ "image/*": [] }, accept), []);
  }
});

test("only an accepted panel returns its URLs", () => {
  assert.equal(accepted(1n), true);
  assert.equal(accepted(0n), false);
  assert.equal(accepted(-1001n), false);
  assert.throws(() => accepted(42n), { code: "INTERNAL" });
});

async function panels(state) {
  state.PlatformError = PlatformError;
  return importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    "@lapisui/core/window-runtime": "export const windowClosing = () => state.lifecycle?.mounted ? state.lifecycle.closing : undefined;",
    "@lapisui/capability-types/objc": 'export const objcError = e => e instanceof state.PlatformError ? e : new state.PlatformError("INTERNAL", e);',
    "../gen/macos.gen.js": `
      class Handle {
        constructor() { state.live++; }
        close() { state.live--; }
        [Symbol.dispose]() { this.close(); }
      }
      export class NSApplication extends Handle {
        static async getSharedApplication() { return new NSApplication(); }
        async getMainWindow() { return state.main ? new Window() : null; }
        async getKeyWindow() { return state.key ? new Window() : null; }
        async getWindows() { return (state.windows ?? []).map(w => Object.assign(new Window(), w)); }
      }
      class Window extends Handle {
        async getVisible() { return this.visible ?? true; }
        async getCanBecomeMainWindow() { return this.document ?? false; }
      }
      class URL extends Handle {
        constructor(href) { super(); this.absoluteString = href; }
      }
      export class UTType extends Handle {
        constructor(id) { super(); this.identifier = id; this.declared = true; }
        static typeWithIdentifier(id) { return new UTType(id); }
      }
      export class NSSavePanel extends Handle {
        static async savePanel() { return new NSSavePanel(); }
        async setAllowedContentTypes(types) { state.types = types.map(t => t.identifier); }
        async setNameFieldStringValue(name) { state.name = name; }
        async runModal() { state.show = "panel"; return state.response ?? 0n; }
        async getURL() { return state.url ? new URL(state.url) : null; }
        async cancel() { state.cancelled++; this.done?.(0n); }
        async beginSheetModalForWindowCompletionHandler(window, done) {
          state.show = "sheet";
          state.owner = window.id;
          if (state.fail) throw new Error("failed");
          if (state.pending) { this.done = done; state.pending(); return; }
          done(0n);
        }
      }
      export class NSOpenPanel extends NSSavePanel {
        static async openPanel() { return new NSOpenPanel(); }
        async setCanChooseDirectories(allow) { state.directory = allow; }
        async setCanChooseFiles(allow) { state.files = allow; }
        async setAllowsMultipleSelection(allow) { state.multiple = allow; }
        async getURLs() { return []; }
      }
    `,
  }, state);
}

test("panels belong to the window while mounted and release their native handles on every exit", async () => {
  const state = { live: 0, cancelled: 0 };
  const host = await panels(state);
  assert.equal(await host.saveFile({ suggestedName: "draft" }), null);
  assert.deepEqual([state.show, state.name, state.live], ["panel", "draft", 0]);
  state.response = 1n;
  await assert.rejects(host.saveFile(), { code: "INTERNAL" });
  state.url = "https://example.org/doc";
  await assert.rejects(host.saveFile(), { code: "UNSUPPORTED_OPTION" });
  assert.equal(state.live, 0);
  state.windows = [{ id: 1, document: false }, { id: 2, document: true, visible: false }, { id: 3, document: true }];
  assert.equal(await host.saveFile(), null);
  assert.deepEqual([state.show, state.owner, state.live], ["sheet", 3, 0]);
  state.windows = [];
  state.key = true;
  assert.equal(await host.openDirectory(), null);
  assert.deepEqual([state.show, state.directory, state.files, state.multiple, state.live], ["sheet", true, false, false, 0]);
  state.main = true;
  const life = new AbortController();
  state.lifecycle = { mounted: true, closing: life.signal };
  const shown = new Promise(resolve => { state.pending = resolve; });
  const pending = host.pickMedia({ mediaTypes: ["image"], maxItems: 2 });
  await shown;
  life.abort();
  assert.equal(await pending, null);
  assert.deepEqual([state.directory, state.files, state.multiple, state.types], [false, true, true, ["public.image"]]);
  assert.deepEqual([state.live, state.cancelled], [0, 1]);
  state.show = undefined;
  assert.equal(await host.exportFile(new Blob()), null);
  assert.deepEqual([state.show, state.live], [undefined, 0]);
  state.lifecycle = undefined;
  state.fail = true;
  await assert.rejects(host.openFiles(), { code: "INTERNAL" });
  assert.equal(state.multiple, true);
  await assert.rejects(host.openFile(), { code: "INTERNAL" });
  assert.equal(state.multiple, false);
  assert.equal(state.live, 0);
});

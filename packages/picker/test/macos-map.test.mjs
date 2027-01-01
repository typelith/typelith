import assert from "node:assert/strict";
import { test } from "node:test";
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
  return importWithStubs(new URL("../src/host/macos.ts", import.meta.url), {
    "@lapisui/core/window-runtime": "export const currentLifecycle = () => state.lifecycle;",
    "@typelith/bindgen-darwin": "export const swiftTransport = () => undefined;",
    "../gen/macos-PanelCancellation.gen.js": `
      export function installTransport() {}
      export class NSSavePanel {
        constructor(handle) { this.handle = handle; }
        async cancel() { state.cancelled++; this.handle.done({ rawValue: 0n }); }
      }
    `,
    "../gen/macos.gen.js": `
      export function installTransport() {}
      class Handle {
        constructor() { state.live++; }
        async close() { state.live--; }
        [Symbol.asyncDispose]() { return this.close(); }
      }
      export class NSApplication extends Handle {
        static async shared() { return new NSApplication(); }
        async mainWindow() { if (state.main) return new Window(); }
        async keyWindow() { if (state.key) return new Window(); }
        async windows() { return (state.windows ?? []).map(w => Object.assign(new Window(), w)); }
      }
      class Window extends Handle {
        async isVisible() { return this.visible ?? true; }
        async canBecomeMain() { return this.document; }
      }
      export class UTType extends Handle {
        static data() { return new UTType(); }
        static image() { return new UTType(); }
        identifier() { return "public.image"; }
      }
      export class NSSavePanel extends Handle {
        constructor(handle) { super(); if (handle) { state.live--; return handle; } this.handle = this; }
        static async init() { return new this(); }
        async setAllowedContentTypes(types) { state.types = types.map(t => t.identifier()); }
        async setNameFieldStringValue(name) { state.name = name; }
        async runModal() { state.show = "panel"; return { rawValue: state.response ?? 0n }; }
        async url() { return state.url; }
        async beginSheetModal(window) {
          state.show = "sheet";
          state.owner = window.id;
          if (state.fail) throw new Error("failed");
          if (state.pending) return new Promise(done => { this.done = done; state.pending(); });
          return { rawValue: 0n };
        }
      }
      export class NSOpenPanel extends NSSavePanel {
        async setCanChooseDirectories(allow) { state.directory = allow; }
        async setCanChooseFiles(allow) { state.files = allow; }
        async setAllowsMultipleSelection(allow) { state.multiple = allow; }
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
  assert.deepEqual((await pending).files, []);
  assert.deepEqual([state.directory, state.files, state.multiple, state.types], [false, true, true, ["public.image"]]);
  assert.deepEqual([state.live, state.cancelled], [0, 1]);
  state.show = undefined;
  assert.equal(await host.exportFile(new Blob()), "cancelled");
  assert.deepEqual([state.show, state.live], [undefined, 0]);
  state.lifecycle = undefined;
  state.fail = true;
  await assert.rejects(host.openFiles(), { code: "INTERNAL" });
  assert.equal(state.live, 0);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { loginStatus, measurementOf, packaging, parseLaunch } from "../src/host/macos-map.ts";

test("a sandbox takes precedence over a bundle and unknown measurement systems stay unknown", () => {
  assert.deepEqual([packaging(false), packaging(true), packaging(false, "id"), packaging(true, "id")],
    ["bare", "bundle", "sandbox", "sandbox"]);
  assert.deepEqual(["U.S.", "U.K.", "Metric", "other"].map(measurementOf), ["us", "uk", "metric", null]);
});

test("locale observations start on first read, coalesce and end on abort", async () => {
  const state = { id: "fr_CA", timeZone: "America/Toronto", template: "HH 'h'", measurement: "Metric", closes: 0 };
  const host = await importWithStubs(new URL("../src/host/macos-locale.ts", import.meta.url), {
    "lith:ffi": 'export const objc = { constant: name => name };',
    "@lapisui/capability-types/objc": `
      export function observeNotifications(_names, listener) {
        state.change = listener;
        return { close() { state.closes++; }, [Symbol.dispose]() { this.close(); } };
      }`,
    "../gen/macos.gen.js": `
      const box = v => ({ as: () => v, close() {}, [Symbol.dispose]() {} });
      export const NSLocale = { get autoupdatingCurrentLocale() {
        return { get localeIdentifier() { return state.id; }, objectForKey: () => box(state.measurement), close() {}, [Symbol.dispose]() {} };
      } };
      export const NSTimeZone = { get localTimeZone() { return { get name() { return state.timeZone; }, close() {}, [Symbol.dispose]() {} }; } };
      export const NSDateFormatter = { dateFormatFromTemplateOptionsLocale: () => state.template };`,
  }, state);
  const controller = new AbortController();
  const feed = host.watchLocale({ signal: controller.signal });
  const reader = feed[Symbol.asyncIterator]();
  assert.equal(state.change, undefined);
  const first = reader.next();
  state.change();
  state.template = "h a";
  state.change();
  assert.deepEqual((await first).value, { language: "fr-CA", timeZone: "America/Toronto", hour24: false, measurementSystem: "metric" });
  for (const zone of ["UTC", "Europe/Paris"]) {
    state.timeZone = zone;
    state.change();
  }
  assert.equal((await reader.next()).value.timeZone, "Europe/Paris");
  const pending = reader.next();
  controller.abort();
  await feed.close();
  assert.equal((await pending).done, true);
  assert.equal(state.closes, 1);
});

test("only a string argument list and absolute working directory are a launch", () => {
  const launch = { args: ["", "a b", "猫"], from: "/work" };
  assert.deepEqual(parseLaunch(JSON.stringify(launch)), launch);
  assert.equal(parseLaunch("{"), undefined);
  for (const value of [true, null, [], {}, { args: [1], from: "/" }, { args: [], from: "." }, { args: [], from: "/\0" }])
    assert.equal(parseLaunch(JSON.stringify(value)), undefined);
});

test("registration respects a login item that needs approval", async () => {
  assert.deepEqual([1n, 0n, 2n, 3n].map(loginStatus),
    ["enabled", "disabled", "disabled", "unsupported"]);
  const state = { status: 0n, calls: [] };
  const host = await importWithStubs(new URL("../src/host/macos-autostart.ts", import.meta.url), {
    "lith:ffi": 'export const objc = { load() {} };',
    "@lapisui/capability-types/objc": 'export const objcError = e => e;',
    "./macos-files.js": 'export const isBundled = () => true;',
    "../gen/macos.gen.js": `
      export const SMAppServiceStatusNotRegistered = 0n, SMAppServiceStatusEnabled = 1n, SMAppServiceStatusRequiresApproval = 2n, SMAppServiceStatusNotFound = 3n;
      export const SMAppService = { get mainAppService() { return {
        get status() { return state.status; },
        registerAndReturnError() { state.calls.push("register"); state.status = 1n; },
        unregisterWithCompletionHandler(cb) { state.calls.push("unregister"); state.status = 0n; cb(null); },
        close() {}, [Symbol.dispose]() {},
      }; } };`,
  }, state);
  assert.equal(await host.autostartStatus(), "disabled");
  await assert.rejects(host.setAutostart(true, { args: [] }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(await host.setAutostart(true), "enabled");
  assert.equal(await host.setAutostart(true), "enabled");
  state.status = 2n;
  assert.equal(await host.setAutostart(true), "disabled");
  assert.equal(await host.setAutostart(false), "disabled");
  assert.equal(await host.setAutostart(false), "disabled");
  state.status = 3n;
  assert.equal(await host.setAutostart(true), "unsupported");
  assert.deepEqual(state.calls, ["register", "unregister"]);
});

test("desktop actions pass the label, resolved path, buttons and review request to AppKit and StoreKit", async () => {
  const state = { calls: [] };
  const host = await importWithStubs(new URL("../src/host/macos-desktop.ts", import.meta.url), {
    "lith:ffi": 'export const objc = { load() {} };',
    "lith:fs": "export const existsSync = path => path === '/dir/a b' || path === '/app/receipt';",
    "lith:path": "export const resolve = path => '/dir/' + path;",
    "./macos-files.js": 'export const isBundled = () => true;',
    "../gen/macos.gen.js": `
      const disposable = o => Object.assign({ close() {}, [Symbol.dispose]() {} }, o);
      export const NSApplication = { getSharedApplication: async () => disposable({
        getDockTile: async () => disposable({ setBadgeLabel: async v => { state.calls.push(["badge", v ?? undefined]); } }),
        getMainWindow: async () => null, getKeyWindow: async () => null, getWindows: async () => [],
      }) };
      export const NSWorkspace = { getSharedWorkspace: async () => disposable({
        activateFileViewerSelectingURLs: async urls => { state.calls.push(["reveal", urls[0].path]); },
      }) };
      export const NSURL = { fileURLWithPath: path => disposable({ path }) };
      export const NSAlert = { init: async () => {
        let text = "", buttons = 0;
        return disposable({
          setMessageText: async m => { text = m; },
          addButtonWithTitle: async () => { buttons++; return disposable({ setKeyEquivalent: async () => {} }); },
          runModal: async () => { state.calls.push([text, buttons > 1]); return text === "Yes" ? 1000n : 1001n; },
        });
      } };
      export const NSBundle = { get mainBundle() { return disposable({ appStoreReceiptURL: disposable({ path: "/app/receipt" }) }); } };
      export const SKStoreReviewController = { requestReview: async () => { state.calls.push(["review"]); } };`,
  }, state);
  for (const count of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(host.setBadge(count), { code: "UNSUPPORTED_OPTION" });
  for (const count of [0, 42, null]) await host.setBadge(count);
  for (const path of ["", "\0", "missing"]) await assert.rejects(host.revealFile(path), { code: "UNSUPPORTED_OPTION" });
  await host.revealFile("a b");
  await host.alert("Message");
  assert.equal(await host.confirm("Yes"), true);
  assert.equal(await host.confirm("No"), false);
  await host.requestReview();
  assert.deepEqual(state.calls, [["badge", "0"], ["badge", "42"], ["badge", undefined], ["reveal", "/dir/a b"],
    ["Message", false], ["Yes", true], ["No", true], ["review"]]);
});

test("the delegate backlog and later notifications share per-consumer acknowledgement", { timeout: 5000 }, async () => {
  const state = { changes: new Set(), batches: [["example:first", "file:///a%20b", "file:///c"]] };
  const host = await importWithStubs(new URL("../src/host/macos-launches.ts", import.meta.url), {
    "./launches.js": true,
    "./instance.js": true,
    "lith:process": 'export const argv = [], cwd = () => "/";',
    "lith:fs": `
      export const existsSync = path => ["/a b", "/c"].includes(path);
      export const statSync = () => ({ size: 1, isFile: () => true });
      export const file = () => ({ type: "", stream: () => new Blob(["1"]).stream() });`,
    "@lapisui/capability-types/objc": `
      export function observeNotifications(_names, listener) {
        state.changes.add(listener);
        return { close() { state.changes.delete(listener); }, [Symbol.dispose]() { this.close(); } };
      }`,
    "../gen/macos.gen.js": `
      export const NSMutableArray = { init: () => ({ items: [], as() { return this.items; }, close() {}, [Symbol.dispose]() {} }) };
      export const NSNotificationCenter = { get defaultCenter() { return {
        postNotificationNameObject(_name, batches) { batches.items.push(...state.batches.splice(0)); },
        close() {}, [Symbol.dispose]() {},
      }; } };`,
  }, state);
  const read = feed => feed[Symbol.asyncIterator]().next();
  const live = host.deepLinks({ consumer: "editor", start: "live" });
  const first = host.deepLinks({ consumer: "editor" });
  assert.equal((await read(first)).value.url, "example:first");
  await first.close();
  const again = host.deepLinks({ consumer: "editor" });
  const link = (await read(again)).value;
  assert.equal(link.url, "example:first");
  await link.ack();
  await link.ack();
  await again.close();
  const after = host.deepLinks({ consumer: "editor" });
  const other = host.deepLinks({ consumer: "other" });
  assert.equal((await read(other)).value.url, "example:first");
  const items = host.openItems({ consumer: "editor" });
  const opened = (await read(items)).value;
  assert.deepEqual(opened.selection.files.map(f => f.name), ["a b", "c"]);
  await opened.selection.close();
  await opened.selection.close();
  await assert.rejects(opened.selection.files[0].openStream(), { name: "AbortError" });
  await items.close();
  const replay = host.openItems({ consumer: "editor" });
  const files = (await read(replay)).value;
  assert.equal(files.selection.files[0].name, "a b");
  const source = files.selection.files[0];
  await assert.rejects(source.openStream({ signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(await new Response(await source.openStream()).text(), "1");
  await source.close();
  await source.close();
  await assert.rejects(source.openStream(), { name: "AbortError" });
  await files.ack();
  await files.selection.close();
  const more = host.openItems({ consumer: "editor" });
  const independent = host.openItems({ consumer: "other" });
  const original = (await read(independent)).value.selection;
  assert.equal(original.files.length, 2);
  await original.close();
  state.batches.push(["example:second", "file:///c"]);
  for (const change of state.changes) change();
  for (const feed of [after, other, live]) assert.equal((await read(feed)).value.url, "example:second");
  for (const feed of [more, replay, independent]) {
    const selection = (await read(feed)).value.selection;
    assert.deepEqual(selection.files.map(f => f.name), ["c"]);
    await selection.close();
  }
  for (const feed of [after, other, live, replay, more, independent]) {
    const pending = read(feed);
    await feed.close();
    await feed.close();
    assert.equal((await pending).done, true);
  }
  assert.equal(state.changes.size, 0);
});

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
  assert.deepEqual([1n, 0n, 2n].map(loginStatus), [true, false, false]);
  assert.throws(() => loginStatus(3n), { code: "UNSUPPORTED_OS" });
  const state = { status: 0n, calls: [] };
  const host = await importWithStubs(new URL("../src/host/macos-autostart.ts", import.meta.url), {
    "lith:ffi": 'export const objc = { load() {} };',
    "@lapisui/capability-types/objc": 'export const objcError = e => e, objcVoid = f => new Promise((ok, no) => f(e => e !== null ? no(e) : ok()));',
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
  assert.equal(await host.autostart.get(), false);
  await assert.rejects(host.autostart.set(true, { args: [] }), { code: "UNSUPPORTED_OPTION" });
  await host.autostart.set(true);
  assert.equal(await host.autostart.get(), true);
  await host.autostart.set(true);
  assert.equal(await host.autostart.get(), true);
  state.status = 2n;
  await assert.rejects(host.autostart.set(true), { code: "SYSTEM_POLICY" });
  assert.equal(await host.autostart.get(), false);
  await host.autostart.set(false);
  assert.equal(await host.autostart.get(), false);
  await host.autostart.set(false);
  assert.equal(await host.autostart.get(), false);
  state.status = 3n;
  await assert.rejects(host.autostart.get(), { code: "UNSUPPORTED_OS" });
  await assert.rejects(host.autostart.set(true), { code: "UNSUPPORTED_OS" });
  assert.deepEqual(state.calls, ["register", "unregister"]);
});

test("desktop actions pass the label, resolved path, buttons and review request to AppKit and StoreKit", async () => {
  const state = { calls: [] };
  const macGen = `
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
    export const SKStoreReviewController = { requestReview: async () => { state.calls.push(["review"]); } };`;
  const desktop = await importWithStubs(new URL("../src/host/macos-desktop.ts", import.meta.url), {
    "lith:fs": "export const existsSync = path => path === '/dir/a b';",
    "lith:path": "export const resolve = path => '/dir/' + path;",
    "../gen/macos.gen.js": macGen,
  }, state);
  const dialog = await importWithStubs(new URL("../src/host/dialog/macos.ts", import.meta.url), {
    "../../gen/macos.gen.js": macGen,
  }, state);
  const review = await importWithStubs(new URL("../src/host/review/macos.ts", import.meta.url), {
    "lith:ffi": 'export const objc = { load() {} };',
    "lith:fs": "export const existsSync = path => path === '/app/receipt';",
    "../macos-files.js": 'export const isBundled = () => true;',
    "../../gen/macos.gen.js": macGen,
  }, state);
  for (const count of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(desktop.setBadge(count), { code: "UNSUPPORTED_OPTION" });
  for (const count of [0, 42, null]) await desktop.setBadge(count);
  for (const path of ["", "\0", "missing"]) await assert.rejects(desktop.revealFile(path), { code: "UNSUPPORTED_OPTION" });
  await desktop.revealFile("a b");
  await dialog.alert("Message");
  assert.equal(await dialog.confirm("Yes"), true);
  assert.equal(await dialog.confirm("No"), false);
  await review.requestReview();
  assert.deepEqual(state.calls, [["badge", "0"], ["badge", "42"], ["badge", undefined], ["reveal", "/dir/a b"],
    ["Message", false], ["Yes", true], ["No", true], ["review"]]);
});

test("the delegate backlog and later notifications feed a single launches() reader without losing unread batches", { timeout: 5000 }, async () => {
  const state = { changes: new Set(), batches: [["example:first", "file:///a%20b", "file:///c"], ["example:queued"]] };
  const host = await importWithStubs(new URL("../src/host/macos-launches.ts", import.meta.url), {
    "./launches.js": true,
    "./launch-hub.js": true,
    "./instance.js": true,
    "lith:process": 'export const argv = [], cwd = () => "/", env = {};',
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
  const first = host.launches();
  const duplicate = host.launches();
  await assert.rejects(read(duplicate), { code: "SYSTEM_POLICY" });

  const one = (await read(first)).value;
  assert.deepEqual(one.urls, ["example:first"]);
  assert.deepEqual(one.files.map(f => f.name), ["a b", "c"]);
  const source = one.files[0];
  await assert.rejects(source.openStream({ signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(await new Response(await source.openStream()).text(), "1");
  await source.close();
  await source.close();
  await assert.rejects(source.openStream(), { name: "AbortError" });
  await one.files[1].close();
  await first.close();
  assert.equal(state.changes.size, 0);

  // Closing after reading the first batch left the second batch intact for the next reader.
  const second = host.launches();
  const queued = (await read(second)).value;
  assert.deepEqual(queued.urls, ["example:queued"]);
  assert.deepEqual(queued.files, []);

  const pending = read(second);
  state.batches.push(["example:second", "file:///c"]);
  for (const change of state.changes) change();
  const live = (await pending).value;
  assert.deepEqual(live.urls, ["example:second"]);
  assert.deepEqual(live.files.map(f => f.name), ["c"]);
  await live.files[0].close();

  const waitEnd = read(second);
  await second.close();
  await second.close();
  assert.equal((await waitEnd).done, true);
  assert.equal(state.changes.size, 0);
});

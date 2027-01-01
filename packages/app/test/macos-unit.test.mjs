import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { loginStatus, measurementOf, packaging, parseLaunch } from "../src/host/macos-map.ts";

test("a sandbox takes precedence over a bundle and unknown measurement systems stay unknown", () => {
  assert.deepEqual([packaging(false), packaging(true), packaging(false, "id"), packaging(true, "id")],
    ["bare", "bundle", "sandbox", "sandbox"]);
  assert.deepEqual(["ussystem", "uksystem", "metric", "other"].map(measurementOf), ["us", "uk", "metric", null]);
});

test("locale observations start on first read, coalesce and end on abort", async () => {
  const state = { language: "fr-CA", timeZone: "America/Toronto", hour24: true, measurement: "metric", closes: 0 };
  const host = await importWithStubs(new URL("../src/host/macos-locale.ts", import.meta.url), {
    "./macos-services.js": `
      export const Application = { currentLocale: () => state };
      export const LocaleObserver = { init(change) { state.change = change; return { async close() { state.closes++; } }; } };`,
  }, state);
  const controller = new AbortController();
  const feed = host.watchLocale({ signal: controller.signal });
  const reader = feed[Symbol.asyncIterator]();
  assert.equal(state.change, undefined);
  const first = reader.next();
  state.change();
  state.hour24 = false;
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
  assert.deepEqual(["enabled", "notRegistered", "requiresApproval", "notFound"].map(loginStatus),
    ["enabled", "disabled", "disabled", "unsupported"]);
  const state = { kind: "notRegistered", calls: [] };
  const host = await importWithStubs(new URL("../src/host/macos-autostart.ts", import.meta.url), {
    "./macos-services.js": `
      export const Application = { bundled: () => true };
      export const LoginItem = {
        status: () => ({ kind: state.kind }),
        register() { state.calls.push("register"); state.kind = "enabled"; },
        async unregister() { state.calls.push("unregister"); state.kind = "notRegistered"; },
      };`,
  }, state);
  assert.equal(await host.autostartStatus(), "disabled");
  await assert.rejects(host.setAutostart(true, { args: [] }), { code: "UNSUPPORTED_OPTION" });
  assert.equal(await host.setAutostart(true), "enabled");
  assert.equal(await host.setAutostart(true), "enabled");
  state.kind = "requiresApproval";
  assert.equal(await host.setAutostart(true), "disabled");
  assert.equal(await host.setAutostart(false), "disabled");
  assert.equal(await host.setAutostart(false), "disabled");
  state.kind = "notFound";
  assert.equal(await host.setAutostart(true), "unsupported");
  assert.deepEqual(state.calls, ["register", "unregister"]);
});

test("desktop actions pass the label, resolved path, buttons and review request to AppKit and StoreKit", async () => {
  const state = { calls: [] };
  const host = await importWithStubs(new URL("../src/host/macos-desktop.ts", import.meta.url), {
    "lith:fs": "export const existsSync = path => path === '/dir/a b';",
    "lith:path": "export const resolve = path => '/dir/' + path;",
    "./macos-services.js": `
      export const Application = { bundled: () => true };
      export const Desktop = {
        async badge(value) { state.calls.push(["badge", value]); },
        async reveal(path) { state.calls.push(["reveal", path]); },
        async dialog(message, confirm) { state.calls.push([message, confirm]); return message === "Yes"; },
        async review() { state.calls.push(["review"]); return true; },
      };`,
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
    "./macos-services.js": `export const LaunchObserver = {
      init(callback) {
        state.changes.add(callback);
        return { take: () => state.batches.splice(0), async close() { state.changes.delete(callback); } };
      }
    };`,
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

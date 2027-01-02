import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

test("Windows loopback allows undefined state (rejects only empty string) and Linux propagates raw serve() error", async () => {
  const rawServeErr = new Error("raw bind EADDRINUSE");
  globalThis.__lithTestServeErr = null;
  const httpStub = "data:text/javascript," + encodeURIComponent(`
    export async function serve(_opts, _handler) {
      if (globalThis.__lithTestServeErr) throw globalThis.__lithTestServeErr;
      return { port: 43210, async close() {} };
    }
  `);
  const linuxStub = "data:text/javascript," + encodeURIComponent(`
    export const windowClosing = () => undefined;
    export const dbus = { variant: (s, v) => ({ signature: s, value: v }) };
    export const sessionBus = async () => ({ closed: false });
    export const OpenURI = class {}, PORTAL = "", PORTAL_PATH = "";
    export const busError = (e) => { const err = new Error("wrapped:" + e.message); err.code = "INTERNAL"; return err; };
    export const portalRequest = async () => ({ code: 0 });
    export const responseError = () => undefined;
  `);
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "lith:http") return { url: httpStub, shortCircuit: true };
      if (context.parentURL?.includes("/browser/src/host/linux.ts") &&
          ["lith:ffi", "@lapisui/core/window-runtime", "../gen/linux.gen.js", "@typelith/bindgen-dbus/bus", "@typelith/bindgen-dbus/errors", "@typelith/bindgen-dbus/portal"].includes(specifier)) {
        return { url: linuxStub, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });
  try {
    const { loopbackAuthSession } = await import(new URL("../src/host/loopback.ts?test=r2", import.meta.url).href);
    const linux = await import(new URL("../src/host/linux.ts?test=r2", import.meta.url).href);

    // Windows default: undefined state is allowed (reaches open callback), "" is rejected
    const ac = new AbortController();
    const pending = loopbackAuthSession(
      { redirect: { kind: "loopback", path: "/cb" }, state: undefined, authorizationUrl: (r) => "https://idp.example/?r=" + encodeURIComponent(r), signal: ac.signal },
      () => { ac.abort(); return true; },
    );
    assert.equal(await pending, null);
    await assert.rejects(
      loopbackAuthSession(
        { redirect: { kind: "loopback", path: "/cb" }, state: "", authorizationUrl: () => "https://idp.example/" },
        () => true,
      ),
      { code: "UNSUPPORTED_OPTION" },
    );

    // Linux: undefined state is rejected, and serve() failure propagates raw (NOT wrapped by busError)
    await assert.rejects(
      linux.signIn({ redirect: { kind: "loopback", path: "/cb" }, state: undefined, authorizationUrl: () => "https://idp.example/" }),
      { code: "UNSUPPORTED_OPTION" },
    );
    globalThis.__lithTestServeErr = rawServeErr;
    await assert.rejects(
      linux.signIn({ redirect: { kind: "loopback", path: "/cb" }, state: "s1", authorizationUrl: () => "https://idp.example/" }),
      (e) => e === rawServeErr,
    );
  } finally {
    hook.deregister();
    delete globalThis.__lithTestServeErr;
  }
});

test("a session aborted while its server starts opens no browser and closes the server", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  for (const host of ["loopback", "linux", "android"]) {
    const state = { started: Promise.withResolvers(), log: [] };
    const nothing = `export const dbus = { variant: (s, v) => ({ signature: s, value: v }) }, sessionBus = async () => ({ closed: false }), OpenURI = class {}, PORTAL = "", PORTAL_PATH = "", busError = e => e, responseError = () => undefined, portalRequest = async () => { state.log.push("open"); return { code: 0 }; };`;
    const module = await importWithStubs(new URL(`../src/host/${host}.ts`, import.meta.url), {
      "@lapisui/core/window-runtime": "export const windowClosing = () => undefined;",
      "lith:http": `export const serve = async () => { await state.started.promise; return { port: 1, async close() { state.log.push("closed"); } }; };`,
      "lith:ffi": nothing, "../gen/linux.gen.js": nothing, "@typelith/bindgen-dbus/bus": nothing, "@typelith/bindgen-dbus/errors": nothing, "@typelith/bindgen-dbus/portal": nothing,
      "@typelith/bindgen-android/context": `export const application = () => ({});`,
      "@typelith/bindgen-android/errors": `export const javaError = e => e, javaCall = f => f(), javaCallAsync = f => f();`,
      "../gen/android.gen.js": `
        const disposable = (extra = {}) => ({ close() {}, [Symbol.dispose]() {}, ...extra });
        const intent = () => disposable({ addFlags: () => disposable(), putExtras: () => disposable(), putExtra: () => disposable() });
        export class Context {
          getPackageManager() { return disposable({ queryIntentServices: () => disposable({ size: () => 0 }) }); }
          startActivity() { state.log.push("open"); }
        }
        export const LapisHost = { addResumeListener: () => 1, removeResumeListener() {} };
        export const LapisHost_ResumeListener = { implement: () => disposable({ ref() { return this; } }) };
        export const LapisIntents = {}, LapisIntents_Listener = {};
        export const Uri = { parse: () => disposable() }, Bundle = { create: () => disposable({ putBinder() {} }) };
        export const Intent = { ACTION_VIEW: "android.intent.action.VIEW", FLAG_ACTIVITY_NEW_TASK: 0x10000000, create: intent, createStringUri: intent };`,
    }, state);
    const caller = new AbortController();
    const opts = { redirect: { kind: "loopback", path: "/cb" }, state: "s", authorizationUrl: () => "https://idp.example/", signal: caller.signal };
    const session = host === "loopback" ? module.loopbackAuthSession(opts, () => { state.log.push("open"); return true; }) : module.signIn(opts);
    await new Promise(resolve => setImmediate(resolve));
    caller.abort();
    state.started.resolve();
    const late = new Promise(resolve => setTimeout(resolve, 2000, "waits").unref());
    assert.deepEqual([host, await Promise.race([session, late]), state.log], [host, null, ["closed"]]);
  }
});

test("Linux auth stops waiting for the redirect when its window closes or the caller aborts", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  for (const source of ["window", "caller"]) {
    const window = new AbortController(), caller = new AbortController();
    const state = { owner: { mounted: true, closing: window.signal }, closed: 0, opened: Promise.withResolvers() };
    const linux = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
      "@lapisui/core/window-runtime": "export const windowClosing = () => state.owner?.mounted ? state.owner.closing : undefined;",
      "lith:http": "export const serve = async () => ({ port: 1, async close({ force }) { if (force) state.closed++; } });",
      "lith:ffi": "export const dbus = { variant: (s, v) => ({ signature: s, value: v }) };",
      "@typelith/bindgen-dbus/bus": "export const sessionBus = async () => ({ closed: false });",
      "../gen/linux.gen.js": "export const OpenURI = class {};",
      "@typelith/bindgen-dbus/errors": "export const busError = e => e;",
      "@typelith/bindgen-dbus/portal": `
        export const PORTAL = "", PORTAL_PATH = "", responseError = () => undefined;
        export async function portalRequest(_call, opts) {
          state.opened.resolve(opts.signal);
          return { code: 0 };
        }`,
    }, state);
    const session = linux.signIn({
      redirect: { kind: "loopback", path: "/cb" }, state: "ok",
      authorizationUrl: () => "https://idp.example/", signal: caller.signal,
    });
    state.owner = undefined;
    const signal = await state.opened.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(signal.aborted, false);
    if (source === "window") window.abort();
    else caller.abort();
    assert.equal(signal.aborted, true);
    assert.equal(await session, null);
    assert.equal(state.closed, 1);
    assert.notEqual(caller.signal.aborted, window.signal.aborted);
  }
});

test("Windows auth stops waiting when its window closes, and open refuses what is no URL", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  const window = new AbortController();
  const state = { owner: { mounted: true, closing: window.signal } };
  const host = await importWithStubs(new URL("../src/host/windows.ts", import.meta.url), {
    "@lapisui/core/window-runtime": "export const windowClosing = () => state.owner?.mounted ? state.owner.closing : undefined;",
    "@typelith/bindgen-windows/win32": "export const wide = text => text;",
    "../gen/windows.gen.js": "export const ShellExecuteW = () => 33n;",
    "./loopback.js": `export const loopbackAuthSession = async opts => new Promise(resolve => opts.signal.addEventListener("abort", () => resolve(null)));`,
  }, state);
  const session = host.signIn({ redirect: { kind: "loopback", path: "/cb" }, state: "s", authorizationUrl: () => "" });
  window.abort();
  assert.equal(await session, null);
  await assert.rejects(host.open("not a url", { fallback: "external" }), { code: "UNSUPPORTED_OPTION" });
  const web = await import("../src/host/web.ts");
  globalThis.window = { open: () => assert.fail("nothing to open") };
  await assert.rejects(web.open("not a url", { fallback: "external" }), { code: "UNSUPPORTED_OPTION" });
  delete globalThis.window;
});

test("an Android loopback sign-in answers a wrong state and keeps waiting", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  const state = {};
  const android = await importWithStubs(new URL("../src/host/android.ts?state", import.meta.url), {
    "lith:http": "export const serve = async (options, handler) => { state.handler = handler; return { port: 1, async close() {} }; };",
    "@typelith/bindgen-android/context": "export const application = () => ({});",
    "@typelith/bindgen-android/errors": "export const javaError = e => e, javaCall = f => f(), javaCallAsync = f => f();",
    "../gen/android.gen.js": `
      const disposable = (extra = {}) => ({ close() {}, [Symbol.dispose]() {}, ...extra });
      const intent = () => disposable({ addFlags: () => disposable(), putExtras: () => disposable(), putExtra: () => disposable() });
      export class Context {
        getPackageManager() { return disposable({ queryIntentServices: () => disposable({ size: () => 0 }) }); }
        startActivity() {}
      }
      export const LapisHost = { addResumeListener: () => 1, removeResumeListener() {} };
      export const LapisHost_ResumeListener = { implement: () => disposable({ ref() { return this; } }) };
      export const LapisIntents = {}, LapisIntents_Listener = {};
      export const Uri = { parse: () => disposable() }, Bundle = { create: () => disposable({ putBinder() {} }) };
      export const Intent = { ACTION_VIEW: "android.intent.action.VIEW", FLAG_ACTIVITY_NEW_TASK: 0x10000000, create: intent, createStringUri: intent };`,
  }, state);
  const session = android.signIn({ redirect: { kind: "loopback", path: "/cb" }, state: "right", authorizationUrl: () => "https://idp.example/" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await state.handler(new Request("http://127.0.0.1:1/cb?state=forged"))).status, 400);
  await state.handler(new Request("http://127.0.0.1:1/cb?state=right"));
  assert.equal(await session, "http://127.0.0.1:1/cb?state=right");
});

test("desktop loopback guards malformed request targets with 400 and malformed authorizationUrl with PlatformError", async () => {
  const { importWithStubs } = await import("../../lapis-capability-types/test/support/stub-host.mjs");
  const state = { closed: 0 };
  const { loopbackAuthSession } = await importWithStubs(new URL("../src/host/loopback.ts?malformed", import.meta.url), {
    "lith:http": "export const serve = async (_opts, handler) => { state.handler = handler; return { port: 54321, async close() { state.closed++; } }; };",
  }, state);

  await assert.rejects(
    loopbackAuthSession(
      { redirect: { kind: "loopback", path: "/cb" }, state: "s1", authorizationUrl: () => ":::not-a-valid-url:::" },
      () => true,
    ),
    { code: "UNSUPPORTED_OPTION" },
  );
  assert.equal(state.closed, 1);

  const session = loopbackAuthSession(
    { redirect: { kind: "loopback", path: "/cb" }, state: "ok", authorizationUrl: () => "https://idp.example/auth" },
    () => true,
  );
  await new Promise((r) => setImmediate(r));
  assert.equal((await state.handler({ url: ":::malformed-target:::" })).status, 400);
  assert.equal((await state.handler({ url: "http://127.0.0.1:54321/cb?state=wrong" })).status, 400);
  assert.equal((await state.handler({ url: "http://127.0.0.1:54321/cb?state=ok" })).status, 200);
  assert.equal(await session, "http://127.0.0.1:54321/cb?state=ok");
});

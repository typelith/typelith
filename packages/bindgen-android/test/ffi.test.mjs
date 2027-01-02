// Unit tests for the shared FFI helpers of @typelith/bindgen-android (`errors.ts` and `context.ts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../host-node/src/ts-loader.mjs";
import { jni } from "../test-support/jni-shim.mjs";
import { PlatformError } from "@typelith/bindgen-runtime/transport";

async function withMock(mock, run) {
  const prev = globalThis.__lithJniShim;
  globalThis.__lithJniShim = mock;
  try { return await run(); } finally { globalThis.__lithJniShim = prev; }
}

test("javaError maps Java exceptions strictly by class (and subclass via object), never by text", async () => {
  const { javaError, javaErrorName } = await import("../src/errors.ts?errors=1");
  const sec = new jni.JavaException("java.lang.SecurityException", "denied");
  assert.equal(javaErrorName(sec), "java.lang.SecurityException");
  assert.equal(javaErrorName(new Error("java.lang.SecurityException")), null);
  assert.equal(javaError(sec).code, "PERMISSION_DENIED");
  for (const name of ["java.lang.ClassNotFoundException", "java.lang.NoClassDefFoundError", "java.lang.NoSuchMethodError", "java.lang.NoSuchFieldError"]) {
    assert.equal(javaError(new jni.JavaException(name, "missing")).code, "UNSUPPORTED_OS", name);
  }
  // Message text mentioning SecurityException must never affect the code
  assert.equal(javaError(new jni.JavaException("java.lang.IllegalStateException", "SecurityException: denied")).code, "INTERNAL");
  assert.equal(javaError(new Error("SecurityException")).code, "INTERNAL");
  const existing = new PlatformError("USER_CANCELLED", "keep");
  assert.equal(javaError(existing), existing);
  // Caller override by exact class name
  assert.equal(javaError(new jni.JavaException("java.io.FileNotFoundException", "gone"), { "java.io.FileNotFoundException": "HARDWARE_UNAVAILABLE" }).code, "HARDWARE_UNAVAILABLE");

  // Subclass check via error.object (e.g. RecoverableSecurityException extends SecurityException)
  await withMock({
    classObject: (cls) => ({ cls }),
    method: (cls, name) => cls === "java.lang.Class" && name === "isInstance"
      ? (target, obj) => obj.supers.includes(target.cls)
      : undefined,
  }, async () => {
    const subSec = new jni.JavaException("android.app.RecoverableSecurityException", "need consent", "", { supers: ["java.lang.SecurityException"] });
    assert.equal(javaError(subSec).code, "PERMISSION_DENIED");
    const subIo = new jni.JavaException("java.io.FileNotFoundException", "gone", "", { supers: ["java.io.IOException"] });
    assert.equal(javaError(subIo, { "java.io.IOException": "HARDWARE_UNAVAILABLE" }).code, "HARDWARE_UNAVAILABLE");
  });
});

test("context helpers: application caching, systemService release, permissions and activity results", async () => {
  const ctx = await import("../src/context.ts?ctx=1");

  // No VM -> UNSUPPORTED_OS
  await withMock({ running: () => false }, async () => {
    assert.throws(() => ctx.application(), { code: "UNSUPPORTED_OS" });
    assert.equal(ctx.activity(), null);
  });

  // Null application Context -> UNSUPPORTED_OS
  await withMock({
    running: () => true,
    staticMethod: (cls, name) => cls === "lith.lapis.LapisContext" && name === "application" ? () => null : undefined,
  }, async () => {
    assert.throws(() => ctx.application(), { code: "UNSUPPORTED_OS" });
  });

  let appLookups = 0;
  let granted = new Set();
  const permCallbacks = [];
  const actCallbacks = [];
  const rawClosed = [];
  let hostAlive = true;

  await withMock({
    running: () => true,
    staticMethod(cls, name) {
      if (cls === "lith.lapis.LapisContext" && name === "application") return () => ({ tag: "app", n: ++appLookups });
      if (cls === "lith.lapis.LapisContext" && name === "activity") return () => ({ tag: "act" });
      if (cls === "lith.lapis.LapisHost" && name === "requestRuntimePermissions") {
        return (names, cb) => {
          if (!hostAlive) return false;
          permCallbacks.push({ names, cb });
          return true;
        };
      }
      if (cls === "lith.lapis.LapisHost" && name === "permissionAsked") {
        return (perm) => perm === "android.permission.ASKED";
      }
      if (cls === "lith.lapis.LapisHost" && name === "launchIntentForResult") {
        return (intent, cb) => {
          if (!hostAlive) return false;
          actCallbacks.push({ intent, cb });
          return true;
        };
      }
      if (cls === "lith.lapis.LapisHost" && name === "launchSenderForResult") {
        return (sender, cb) => {
          if (!hostAlive) return false;
          actCallbacks.push({ sender, cb });
          return true;
        };
      }
      return undefined;
    },
    method(cls, name) {
      if (cls === "android.content.Context" && name === "getSystemService") {
        return (_app, svc) => svc === "missing" ? null : {
          as: (type) => ({ svc, type }),
          close() { rawClosed.push(svc); },
          [Symbol.dispose]() { this.close(); },
        };
      }
      if (cls === "android.content.Context" && name === "checkSelfPermission") {
        return (_app, perm) => granted.has(perm) ? 0 : -1;
      }
      return undefined;
    },
  }, async () => {
    // application() is cached once
    const a1 = ctx.application(), a2 = ctx.application();
    assert.equal(a1, a2);
    assert.equal(appLookups, 1);
    assert.deepEqual(ctx.activity(), { tag: "act" });

    // systemService returns the raw Object handle (or null when absent)
    const svc = ctx.systemService("clipboard");
    assert.deepEqual(svc.as("android.content.ClipboardManager"), { svc: "clipboard", type: "android.content.ClipboardManager" });
    svc.close();
    assert.deepEqual(rawClosed, ["clipboard"]);
    assert.equal(ctx.systemService("missing"), null);

    // ensurePermissions: already granted does not prompt
    granted.add("android.permission.A");
    await ctx.ensurePermissions(["android.permission.A"], "use A");
    assert.equal(permCallbacks.length, 0);

    // ensurePermissions: prompts, grants, closes callback
    const p1 = ctx.ensurePermissions(["android.permission.B"], "use B");
    await new Promise(r => setImmediate(r));
    assert.equal(permCallbacks.length, 1);
    assert.equal(permCallbacks[0].cb.reffed, true);
    granted.add("android.permission.B");
    permCallbacks[0].cb.methods.onResult.call(["android.permission.B"], [0]);
    await p1;
    assert.equal(permCallbacks[0].cb.closed, true);

    // ensurePermissions: denied -> PERMISSION_DENIED
    const p2 = ctx.ensurePermissions(["android.permission.C"], "use C");
    await new Promise(r => setImmediate(r));
    permCallbacks[1].cb.methods.onResult.call(["android.permission.C"], [-1]);
    await assert.rejects(p2, { code: "PERMISSION_DENIED" });
    assert.equal(permCallbacks[1].cb.closed, true);

    // launchActivityForResult: success and error
    const r1 = ctx.launchActivityForResult({ action: "PICK" }, "pick");
    await new Promise(r => setImmediate(r));
    assert.equal(actCallbacks.length, 1);
    const dataIntent = { uri: "content://x" };
    actCallbacks[0].cb.methods.onResult.call(-1, dataIntent, null);
    assert.deepEqual(await r1, { resultCode: -1, data: dataIntent });
    assert.equal(actCallbacks[0].cb.closed, true);

    const r2 = ctx.launchActivityForResult({ action: "BAD" }, "pick");
    await new Promise(r => setImmediate(r));
    let closedErrData = false;
    actCallbacks[1].cb.methods.onResult.call(0, { close() { closedErrData = true; } }, "boom");
    await assert.rejects(r2, { code: "INTERNAL", message: /boom/ });
    assert.equal(closedErrData, true);
    assert.equal(actCallbacks[1].cb.closed, true);

    // permissionAsked
    assert.equal(ctx.permissionAsked("android.permission.ASKED"), true);
    assert.equal(ctx.permissionAsked("android.permission.NEW"), false);

    // launchSenderForResult
    const s1 = ctx.launchSenderForResult({ sender: "delete" }, "delete");
    await new Promise(r => setImmediate(r));
    assert.equal(actCallbacks.length, 3);
    actCallbacks[2].cb.methods.onResult.call(-1, null, null);
    assert.deepEqual(await s1, { resultCode: -1, data: null });
    assert.equal(actCallbacks[2].cb.closed, true);

    // No foreground Activity -> INTERNAL and closes callback
    hostAlive = false;
    await assert.rejects(ctx.ensurePermissions(["android.permission.D"], "use D"), { code: "INTERNAL", message: /no foreground Activity/ });
    await assert.rejects(ctx.launchActivityForResult({ action: "X" }, "pick"), { code: "INTERNAL", message: /no foreground Activity/ });
    await assert.rejects(ctx.launchSenderForResult({ sender: "X" }, "delete"), { code: "INTERNAL", message: /no foreground Activity/ });
  });
});

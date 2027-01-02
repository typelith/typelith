// Unit tests for the shared FFI helpers of @typelith/bindgen-android (`errors.ts` and `context.ts`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import "../../host-node/src/ts-loader.mjs";
import { jni } from "../test-support/jni-shim.mjs";
import { PlatformError } from "@typelith/bindgen-runtime/transport";

async function withMock(mock, run) {
  const prev = globalThis.__lithJniShim;
  globalThis.__lithJniShim = mock;
  try { return await run(); } finally { globalThis.__lithJniShim = prev; }
}

test("javaError maps Java exceptions strictly by class (and subclass via object), never by text", async () => {
  const { javaCall, javaCallAsync, javaError, javaErrorName } = await import("../src/errors.ts?errors=1");
  assert.equal(javaCall(() => 42), 42);
  assert.throws(() => javaCall(() => { throw new jni.JavaException("java.lang.SecurityException", "no"); }), { code: "PERMISSION_DENIED" });
  assert.equal(await javaCallAsync(async () => "ok"), "ok");
  await assert.rejects(javaCallAsync(async () => { throw new jni.JavaException("java.lang.SecurityException", "no"); }), { code: "PERMISSION_DENIED" });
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

test("closeable and cursor helpers close Java resources before releasing JNI handles without masking body errors", async () => {
  const { withCloseable, withCloseableAsync, withCursor, cursorRows, cursorString, cursorLong } = await import("../src/closeable.ts");
  const make = (closeErr = null) => {
    const order = [];
    return {
      order,
      close_() { order.push("close_"); if (closeErr) throw closeErr; },
      close() { order.push("close"); },
      [Symbol.dispose]() { this.close(); },
    };
  };
  const ok = make();
  assert.equal(withCloseable(ok, () => 7), 7);
  assert.deepEqual(ok.order, ["close_", "close"]);

  const masked = make(new Error("close"));
  assert.throws(() => withCloseable(masked, () => { throw new Error("body"); }), /body/);
  assert.deepEqual(masked.order, ["close_", "close"]);

  const closeFail = make(new Error("close"));
  assert.throws(() => withCloseable(closeFail, () => 1), /close/);
  assert.deepEqual(closeFail.order, ["close_", "close"]);

  const asyncOk = make();
  assert.equal(await withCloseableAsync(asyncOk, async () => 9), 9);
  assert.deepEqual(asyncOk.order, ["close_", "close"]);

  assert.equal(withCursor(null, () => 1), undefined);
  assert.throws(() => cursorRows(null, () => 1, "no rows"), { code: "INTERNAL", message: /no rows/ });
  let idx = -1;
  const rows = [["a", 10n], [null, null]];
  const cur = {
    ...make(),
    moveToFirst() { idx = 0; return rows.length > 0; },
    moveToNext() { return ++idx < rows.length; },
    getColumnIndex: n => n === "s" ? 0 : n === "n" ? 1 : -1,
    isNull: i => rows[idx][i] === null,
    getString: i => rows[idx][i],
    getLong: i => rows[idx][i],
  };
  assert.deepEqual(cursorRows(cur, c => [cursorString(c, "s"), cursorLong(c, "n"), cursorString(c, "x")], "none"), [["a", 10n, null], [null, null, null]]);
  assert.deepEqual(cur.order, ["close_", "close"]);
});

// Firmware LapisHost + LapisActivity concurrency tests on a plain JVM (no Android SDK or emulator needed).
const javac = process.env.JAVAC ?? "javac";
const noJdk = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

const FIRMWARE_FAKES = {
  "android/annotation/TargetApi": "public @interface TargetApi { int value(); }",
  "android/content/ComponentName": "public class ComponentName {}",
  "android/content/Intent": "public class Intent { public static final int FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY = 1; public int getFlags() { return 0; } }",
  "android/content/IntentSender": "public class IntentSender {}",
  "android/content/SharedPreferences": `import java.util.*;
    public class SharedPreferences {
      public final Map<String, Boolean> map = new HashMap<>();
      public boolean getBoolean(String k, boolean d) { return map.getOrDefault(k, d); }
      public Editor edit() { return new Editor(); }
      public class Editor {
        public Editor putBoolean(String k, boolean v) { map.put(k, v); return this; }
        public boolean commit() { return true; }
      }
    }`,
  "android/content/Context": `public class Context {
      public static final int MODE_PRIVATE = 0;
      public final SharedPreferences prefs = new SharedPreferences();
      public SharedPreferences getSharedPreferences(String n, int m) { return prefs; }
      public java.io.File getCacheDir() { return new java.io.File(System.getProperty("cache")); }
    }`,
  "android/content/pm/ActivityInfo": "public class ActivityInfo { public android.os.Bundle metaData; }",
  "android/content/pm/PackageManager": `public class PackageManager {
      public static final int PERMISSION_GRANTED = 0, PERMISSION_DENIED = -1, GET_META_DATA = 128;
      public static class NameNotFoundException extends Exception {}
      public ActivityInfo getActivityInfo(android.content.ComponentName c, int f) throws NameNotFoundException { return new ActivityInfo(); }
    }`,
  "android/content/res/Configuration": "public class Configuration {}",
  "android/os/Build": "public class Build { public static class VERSION { public static int SDK_INT = 35; } }",
  "android/os/Bundle": "public class Bundle { public String getString(String k, String d) { return d; } }",
  "android/os/Process": "public class Process { public static int myPid() { return 1; } public static void killProcess(int p) {} }",
  "android/util/Log": "public class Log { public static int w(String t, String m) { return 0; } public static int e(String t, String m) { return 0; } }",
  "android/view/KeyEvent": "public class KeyEvent { public static final int META_CTRL_ON = 1, META_ALT_ON = 2, META_SHIFT_ON = 4, META_META_ON = 8, ACTION_DOWN = 0; public int getKeyCode() { return 0; } public int getAction() { return 0; } public int getRepeatCount() { return 0; } public int getMetaState() { return 0; } }",
  "android/view/KeyboardShortcutGroup": "public class KeyboardShortcutGroup {}",
  "android/view/Menu": "public interface Menu {}",
  "android/view/View": "public class View { public static final int SYSTEM_UI_FLAG_LAYOUT_STABLE = 1, SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN = 2, SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION = 4; public void setSystemUiVisibility(int v) {} public boolean onCheckIsTextEditor() { return false; } }",
  "android/view/WindowManager": "public class WindowManager { public static class LayoutParams { public static final int SOFT_INPUT_ADJUST_RESIZE = 1; } }",
  "android/view/Window": "public class Window { public static final int FEATURE_NO_TITLE = 1; public boolean requestFeature(int f) { return true; } public void setDecorFitsSystemWindows(boolean b) {} public void setSoftInputMode(int m) {} public View getDecorView() { return new View(); } }",
  "android/widget/EditText": "public class EditText extends android.view.View {}",
  "android/window/BackEvent": "public class BackEvent { public float getProgress() { return 0; } public int getSwipeEdge() { return 0; } }",
  "android/window/OnBackInvokedCallback": "public interface OnBackInvokedCallback { void onBackInvoked(); }",
  "android/window/OnBackAnimationCallback": "public interface OnBackAnimationCallback extends OnBackInvokedCallback { void onBackStarted(BackEvent e); void onBackProgressed(BackEvent e); void onBackCancelled(); }",
  "android/window/OnBackInvokedDispatcher": "public interface OnBackInvokedDispatcher { int PRIORITY_DEFAULT = 0; void registerOnBackInvokedCallback(int p, OnBackInvokedCallback c); void unregisterOnBackInvokedCallback(OnBackInvokedCallback c); }",
  "android/app/Activity": `import java.util.*;
    public class Activity {
      public static final int RESULT_CANCELED = 0;
      public boolean finishing, destroyed;
      public final List<String> shown = new ArrayList<>();
      public final List<Integer> codes = new ArrayList<>();
      public final List<String[]> requested = new ArrayList<>();
      public final ArrayDeque<Runnable> ui = new ArrayDeque<>();
      public boolean isFinishing() { return finishing; }
      public boolean isDestroyed() { return destroyed; }
      public void runOnUiThread(Runnable r) { ui.addLast(r); }
      public void drainUi() { while (!ui.isEmpty()) ui.pollFirst().run(); }
      public void requestPermissions(String[] perms, int code) { requested.add(perms); codes.add(code); shown.add(String.join(",", perms)); }
      public boolean shouldShowRequestPermissionRationale(String p) { return false; }
      public void startActivityForResult(android.content.Intent i, int c) {}
      public void startIntentSenderForResult(android.content.IntentSender s, int c, android.content.Intent f, int fm, int fv, int e) {}
      protected void onCreate(android.os.Bundle s) {}
      protected void onNewIntent(android.content.Intent i) {}
      protected void onActivityResult(int rc, int r, android.content.Intent d) {}
      public void onRequestPermissionsResult(int rc, String[] p, int[] g) {}
      protected void onResume() {}
      protected void onPause() {}
      protected void onStop() {}
      protected void onDestroy() {}
      public void onConfigurationChanged(android.content.res.Configuration c) {}
      public boolean dispatchKeyEvent(android.view.KeyEvent e) { return false; }
      public void onProvideKeyboardShortcuts(List<android.view.KeyboardShortcutGroup> d, android.view.Menu m, int id) {}
      public void onBackPressed() {}
      public boolean moveTaskToBack(boolean n) { return true; }
      public android.view.View getCurrentFocus() { return null; }
      public android.view.Window getWindow() { return new android.view.Window(); }
      public android.content.Intent getIntent() { return new android.content.Intent(); }
      public void setIntent(android.content.Intent i) {}
      public void setContentView(android.view.View v) {}
      public android.content.ComponentName getComponentName() { return new android.content.ComponentName(); }
      public android.content.pm.PackageManager getPackageManager() { return new android.content.pm.PackageManager(); }
      public android.window.OnBackInvokedDispatcher getOnBackInvokedDispatcher() { return null; }
    }`,
  "lith/lapis/LapisContext": `public class LapisContext {
      public static final android.content.Context APP = new android.content.Context();
      public static android.content.Context application() { return APP; }
    }`,
  "lith/lapis/LapisNative": `public class LapisNative {
      public static volatile LapisActivity activity;
      public static volatile boolean closed, backEnabled, backTaken;
      public static final int RESUMED = 1, PAUSED = 2, STOPPED = 3, DESTROYED = 4;
      public static int nativeStart() { return 0; }
      public static void nativeLifecycle(int s) {}
      public static boolean nativeBack(int k, float p, int e) { return false; }
    }`,
  "lith/lapis/LapisSurfaceView": "public class LapisSurfaceView extends android.view.View { public LapisSurfaceView(android.app.Activity a) {} public void requestFocus() {} public void sendLocale() {} public void sendMetrics() {} }",
  "lith/lapis/LapisService": "public class LapisService { public static boolean active() { return false; } }",
  "lith/lapis/LapisReceiver": "public class LapisReceiver { public static boolean opened(android.app.Activity a, android.content.Intent i) { return false; } }",
  "lith/lapis/LapisIntents": "public class LapisIntents { public static void enqueue(android.content.Intent i) {} public static void onNewIntent(android.content.Intent i) {} }",
  "lith/lapis/LapisWindow": "public class LapisWindow { public static void apply(android.app.Activity a) {} }",
};

/** The firmware's Activity and what it uses, with `main` on a plain JVM. Returns the directory of the classes. */
function compileFirmware(dir, main) {
  const sources = Object.entries({ ...FIRMWARE_FAKES, ...main }).map(([name, body]) => {
    const file = join(dir, name + ".java");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `package ${dirname(name).replaceAll("/", ".")};\n${body}\n`);
    return file;
  });
  const firmware = ["LapisOwner", "LapisHost", "LapisActivity"].map(name => resolve(import.meta.dirname, `../../../crates/lapis-host/android/lith/lapis/${name}.java`));
  const built = spawnSync(javac, ["-d", join(dir, "out"), ...sources, ...firmware], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  return join(dir, "out");
}

test("LapisHost makes temporary files and deletes those of earlier processes once", { skip: noJdk }, t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-temporary-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cache = join(dir, "cache");
  mkdirSync(cache);
  for (const name of ["made-left.tmp", "b-other.tmp"]) writeFileSync(join(cache, name), "");
  const classes = compileFirmware(dir, { "lith/lapis/TemporaryMain": `public class TemporaryMain {
      public static void main(String[] args) throws Exception {
        for (int i = 0; i < 3; i++) System.out.println(LapisHost.temporaryFile("made-", ".tmp"));
      }
    }` });
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-Dcache=" + cache, "-cp", classes, "lith.lapis.TemporaryMain"], { encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  const made = run.stdout.trim().split("\n").map(file => basename(file));
  assert.equal(new Set(made).size, 3);
  assert.deepEqual(readdirSync(cache).sort(), [...made, "b-other.tmp"].sort());
});

test("LapisActivity serializes runtime permission requests process-wide and skips or survives terminated Workers", { skip: noJdk }, t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-perms-java-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const main = {
    "lith/lapis/PermsMain": `import java.util.*;
      public class PermsMain {
        static final class FakeProxy implements LapisHost.PermissionResultCallback {
          final String name;
          volatile boolean dead;
          final List<String> log;
          FakeProxy(String name, List<String> log) { this.name = name; this.log = log; }
          @Override public int hashCode() { if (dead) throw new IllegalStateException("closed"); return System.identityHashCode(this); }
          @Override public void onResult(String[] names, int[] grants) {
            if (dead) throw new IllegalStateException("closed");
            log.add(name + ":" + String.join(",", names));
          }
        }
        static void check(boolean ok, String msg) { if (!ok) throw new AssertionError(msg); }
        public static void main(String[] args) {
          LapisActivity act = new LapisActivity();
          LapisNative.activity = act;
          List<String> results = new ArrayList<>();
          FakeProxy w1 = new FakeProxy("w1", results);
          FakeProxy w2 = new FakeProxy("w2", results);
          FakeProxy w3 = new FakeProxy("w3", results);
          FakeProxy mainCb = new FakeProxy("main", results);

          check(LapisHost.requestRuntimePermissions(new String[] {"P1"}, w1), "w1 accepted");
          check(LapisHost.requestRuntimePermissions(new String[] {"P2"}, w2), "w2 accepted");
          check(LapisHost.requestRuntimePermissions(new String[] {"P3"}, w3), "w3 accepted");
          check(LapisHost.requestRuntimePermissions(new String[] {"P4"}, mainCb), "main accepted");
          act.drainUi();

          // Only P1 must be open while P2..P4 wait in the process-wide queue.
          check(act.shown.equals(List.of("P1")), "expected only [P1] open, got " + act.shown);

          // Terminate w1 (active) and w2 (queued) before P1 answers.
          w1.dead = true;
          w2.dead = true;
          act.onRequestPermissionsResult(act.codes.get(0), new String[] {"P1"}, new int[] {0});
          act.drainUi();

          // w2 must be skipped without calling requestPermissions; P3 opens next.
          check(act.shown.equals(List.of("P1", "P3")), "expected [P1, P3], got " + act.shown);
          check(results.isEmpty(), "dead w1 must not record result: " + results);

          act.onRequestPermissionsResult(act.codes.get(1), new String[] {"P3"}, new int[] {0});
          act.drainUi();
          check(act.shown.equals(List.of("P1", "P3", "P4")), "expected [P1, P3, P4], got " + act.shown);

          act.onRequestPermissionsResult(act.codes.get(2), new String[] {"P4"}, new int[] {0});
          act.drainUi();
          check(results.equals(List.of("w3:P3", "main:P4")), "expected [w3:P3, main:P4], got " + results);
          check(!LapisHost.permissionAsked("P2"), "skipped P2 must not be marked asked");
          check(LapisHost.permissionAsked("P3") && LapisHost.permissionAsked("P4"), "answered permissions recorded");

          // LapisHost process lock: mutual exclusion, timeout, release, and dead-holder recovery.
          FakeProxy h1 = new FakeProxy("h1", results);
          FakeProxy h2 = new FakeProxy("h2", results);
          int l1 = LapisHost.acquireLock("k", h1, 100);
          check(l1 > 0, "h1 acquired lock");
          check(LapisHost.acquireLock("k", h2, 30) == 0, "h2 timed out while h1 alive");
          // Killing h1 while h2 waits lets h2 reclaim promptly without waiting for h1 to release.
          Thread killer = new Thread(() -> { try { Thread.sleep(20); } catch (InterruptedException ignored) {} h1.dead = true; });
          killer.start();
          int l2 = LapisHost.acquireLock("k", h2, 1000);
          check(l2 > 0 && l2 != l1, "h2 reclaimed lock after h1 died");
          // Stale release by dead h1 must not unlock h2.
          LapisHost.releaseLock("k", l1);
          FakeProxy h3 = new FakeProxy("h3", results);
          check(LapisHost.acquireLock("k", h3, 30) == 0, "stale releaseLock must not unlock h2");
          LapisHost.releaseLock("k", l2);
          int l3 = LapisHost.acquireLock("k", h3, 100);
          check(l3 > 0, "h3 acquired after release");
          LapisHost.releaseLock("k", l3);

          // LapisHost slot: busy overlap refused, yield allows handoff, superseded release returns false, dead holder reclaimed.
          FakeProxy s1 = new FakeProxy("s1", results);
          FakeProxy s2 = new FakeProxy("s2", results);
          int t1 = LapisHost.claimSlot("nfc", s1);
          check(t1 > 0, "s1 claimed slot");
          check(LapisHost.claimSlot("nfc", s2) == 0, "s2 refused while s1 busy");
          LapisHost.yieldSlot("nfc", t1);
          int t2 = LapisHost.claimSlot("nfc", s2);
          check(t2 > 0 && t2 != t1, "s2 claimed after s1 yielded");
          check(!LapisHost.releaseSlot("nfc", t1), "superseded s1 releaseSlot must return false");
          s2.dead = true;
          int t3 = LapisHost.claimSlot("nfc", s1);
          check(t3 > 0 && t3 != t2, "s1 reclaimed slot after s2 died");
          check(LapisHost.releaseSlot("nfc", t3), "current owner releaseSlot returns true");
          check(!LapisHost.releaseSlot("nfc", t3), "second releaseSlot returns false");
          System.out.println("OK");
        }
      }`,
  };
  const classes = compileFirmware(dir, main);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", classes, "lith.lapis.PermsMain"], { encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(run.stdout.trim(), "OK");
});

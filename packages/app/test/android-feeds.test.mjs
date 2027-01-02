// The signal of a subscription on Android: it wakes who waits for the next link, file or locale, and takes the native listener off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { androidHost } from "../../bindgen-android/test-support/host.mjs";

const { host, fixture } = await androidHost(new URL("../src/host/android.ts?feeds", import.meta.url), `
  export const listeners = new Set();
  const noop = { close() {}, [Symbol.dispose]() {} };
  export const application = () => ({}), activity = () => null;
  export class Context {
    getContentResolver() { return null; }
    registerReceiver(r) { listeners.add(r); return null; }
    unregisterReceiver(r) { listeners.delete(r); }
  }
  export const LapisIntents_Listener = {
    implement(m) {
      return Object.assign((id, i) => m.onIntent(id, i), { ref() { return this; }, close() {}, [Symbol.dispose]() {} });
    },
  };
  export const LapisIntents_ActivationListener = {
    implement(m) { return { onActivation: m.onActivation, ref() { return this; }, close() {}, [Symbol.dispose]() {} }; },
  };
  export const LapisIntents = {
    addListener(l) { listeners.add(l); return l; },
    removeListener(l) { listeners.delete(l); },
    pendingIds() { listeners.pending = true; return []; },
    intentUris: () => [],
    intentText: i => i.text ?? null,
  };
  export const IntentFilter = { create: () => ({ addAction() {}, close() {}, [Symbol.dispose]() {} }) };
  const locale = { close() {}, [Symbol.dispose]() {}, toLanguageTag: () => "en-US", getCountry: () => "US" };
  export const Locale = { getDefault: () => locale };
  export const TimeZone = { getDefault: () => ({ close() {}, [Symbol.dispose]() {}, getID: () => "UTC" }) };
  export const DateFormat = { is24HourFormat: () => true };
  export const Intent = { ACTION_VIEW: "android.intent.action.VIEW", ACTION_SEND: "android.intent.action.SEND", ACTION_SEND_MULTIPLE: "android.intent.action.SEND_MULTIPLE", FLAG_ACTIVITY_NEW_TASK: 0x10000000 };
  export const Activity = {}, AlertDialog_Builder = {}, DialogInterface_OnClickListener = {}, DialogInterface_OnCancelListener = {}, DialogInterface_OnDismissListener = {}, R_string = {};
  export const File = {}, LapisDocument = {}, LapisDocument_Callback = {}, Uri = {};
`);

for (const [name, open] of [
  ["deepLinks", signal => host.deepLinks({ consumer: "a", start: "live", signal })],
  ["openItems", signal => host.openItems({ consumer: "a", signal })],
  ["watchLocale", signal => host.watchLocale({ signal })],
]) {
  test(`${name}: an abort ends the wait for the next event`, async () => {
    const caller = new AbortController();
    const next = open(caller.signal)[Symbol.asyncIterator]().next();
    assert.equal(fixture.listeners.size, 1);
    caller.abort();
    assert.deepEqual(await Promise.race([next, new Promise(resolve => setTimeout(resolve, 1000, "still waiting"))]), { done: true, value: undefined });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fixture.listeners.size, 0);
    fixture.listeners.pending = false;
    assert.equal((await open(caller.signal)[Symbol.asyncIterator]().next()).done, true);
    assert.equal(fixture.listeners.pending, false, "aborted before the start: nothing is asked for");
  });
}

test("openItems gives a text that was shared without a file", async () => {
  const feed = host.openItems({ consumer: "t" }), next = feed[Symbol.asyncIterator]().next();
  const [deliver] = fixture.listeners;
  const intent = text => ({ text, getAction: () => "android.intent.action.SEND", getType: () => "text/plain", close() {}, [Symbol.dispose]() {} });
  deliver(1n, intent(undefined));
  deliver(2n, intent("a note"));
  const { value } = await next;
  assert.deepEqual([value.text, value.selection.files], ["a note", []]);
  await feed.close();
});

// The firmware's LapisIntents on a plain JVM: what another application hands over must not name what only this one can read.
const javac = process.env.JAVAC ?? "javac";
const noJdk = spawnSync(javac, ["-version"]).status === 0 ? false : "NOT RUN: no JDK (JAVAC, or javac on the PATH)";

const FAKES = {
  "android/net/Uri": `public class Uri {
      final String text; Uri(String text) { this.text = text; }
      public static Uri parse(String text) { return new Uri(text); }
      public String getScheme() { return text.substring(0, text.indexOf(':')); }
      public String getAuthority() { return text.split("/")[2]; }
      public String getEncodedAuthority() { return null; } public String getEncodedPath() { return null; } public String getEncodedSchemeSpecificPart() { return ""; }
      public boolean isHierarchical() { return true; } public String getQueryParameter(String k) { return null; }
      @Override public String toString() { return text; } }`,
  "android/content/ClipData": "public class ClipData { public static class Item { public android.net.Uri getUri() { return null; } } public int getItemCount() { return 0; } public Item getItemAt(int i) { return null; } }",
  "android/content/Intent": `public class Intent {
      public static final String ACTION_VIEW = "view", ACTION_SEND = "send", ACTION_SEND_MULTIPLE = "many", EXTRA_STREAM = "stream", EXTRA_TEXT = "text";
      public java.util.ArrayList<android.net.Uri> streams = new java.util.ArrayList<>();
      public String getAction() { return ACTION_SEND_MULTIPLE; } public android.net.Uri getData() { return null; } public String getDataString() { return null; }
      public ClipData getClipData() { return null; } @SuppressWarnings("unchecked") public <T> T getParcelableExtra(String k) { return null; }
      @SuppressWarnings("unchecked") public <T> java.util.ArrayList<T> getParcelableArrayListExtra(String k) { return (java.util.ArrayList<T>) streams; }
      public CharSequence getCharSequenceExtra(String k) { return null; } public String getStringExtra(String k) { return null; } public String[] getStringArrayExtra(String k) { return null; } }`,
  "android/content/pm/ProviderInfo": "public class ProviderInfo { public String packageName; }",
  "android/content/pm/PackageManager": `public class PackageManager { public ProviderInfo resolveContentProvider(String authority, int flags) {
      if (!authority.endsWith(".files")) return null;
      ProviderInfo p = new ProviderInfo(); p.packageName = authority.substring(0, authority.length() - 6); return p; } }`,
  "android/content/Context": `public class Context { public String getPackageName() { return "me"; } public android.content.pm.PackageManager getPackageManager() { return new android.content.pm.PackageManager(); } }`,
  "lith/lapis/LapisContext": "public class LapisContext { public static android.content.Context application() { return new android.content.Context(); } }",
  "lith/lapis/LapisHost": "public class LapisHost { static void ignoreReturn() {} }",
  "lith/lapis/IntentsMain": `public class IntentsMain {
      public static void main(String[] args) {
        android.content.Intent intent = new android.content.Intent();
        for (String u : new String[] {"file:///data/data/me/files/key", "FILE:///sdcard/a", "content://me.files/secret", "content://0@me.files/secret",
            "content://other.files/a", "content://media/external/1"}) intent.streams.add(android.net.Uri.parse(u));
        for (android.net.Uri u : LapisIntents.intentUris(intent)) System.out.println(u);
      } }`,
};

test("a share does not hand over a file: URL or this application's own documents", { skip: noJdk }, t => {
  const dir = mkdtempSync(join(tmpdir(), "lith-intents-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sources = Object.entries(FAKES).map(([name, body]) => {
    const file = join(dir, name + ".java");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `package ${dirname(name).replaceAll("/", ".")};\n${body}\n`);
    return file;
  });
  const firmware = ["LapisIntents", "LapisOwner"].map(name => join(import.meta.dirname, "../../../crates/lapis-host/android/lith/lapis", name + ".java"));
  const built = spawnSync(javac, ["-d", join(dir, "out"), ...sources, ...firmware], { encoding: "utf8" });
  assert.equal(built.status, 0, built.stderr);
  const run = spawnSync(javac.replace(/javac$/, "java"), ["-cp", join(dir, "out"), "lith.lapis.IntentsMain"], { encoding: "utf8", timeout: 20_000 });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.stdout.trim().split("\n"), ["content://other.files/a", "content://media/external/1"]);
});

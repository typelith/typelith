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
  export const queue = [];
  const disp = (o = {}) => ({ ...o, close() {}, [Symbol.dispose]() {} });
  export const application = () => disp(), activity = () => null;
  export class Context {
    getContentResolver() { return null; }
    async registerReceiver(r) { listeners.add(r); return null; }
    async unregisterReceiver(r) { listeners.delete(r); }
  }
  export const LapisIntents_LaunchListener = { implement: impl => disp({ impl, ref() { return this; } }) };
  export const LapisIntents = {
    addLaunchListener(l) { listeners.add(l); return l; },
    removeListener(l) { listeners.delete(l); },
    takeNext() { listeners.taken = true; return queue.shift() ?? null; },
    intentArgs: i => i.args ?? [],
    intentUris: () => [],
    intentText: i => i.text ?? null,
  };
  export const IntentFilter = { create: () => disp({ addAction() {} }) };
  const locale = disp({ toLanguageTag: () => "en-US", getCountry: () => "US" });
  export const Locale = { getDefault: () => locale };
  export const TimeZone = { getDefault: () => disp({ getID: () => "UTC" }) };
  export const DateFormat = { is24HourFormat: () => true };
  export const Intent = { ACTION_VIEW: "android.intent.action.VIEW", ACTION_SEND: "android.intent.action.SEND", ACTION_SEND_MULTIPLE: "android.intent.action.SEND_MULTIPLE", FLAG_ACTIVITY_NEW_TASK: 0x10000000 };
  export const File = {}, LapisDocument = {}, LapisDocument_Callback = {}, Uri = {};
`);

for (const [name, open] of [
  ["launches", signal => host.launches({ signal })],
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
    fixture.listeners.taken = false;
    assert.equal((await open(caller.signal)[Symbol.asyncIterator]().next()).done, true);
    assert.equal(fixture.listeners.taken, false, "aborted before the start: nothing is asked for");
  });
}

test("launches delivers shared text, enforces single reader, and preserves unread intents across close", async () => {
  const intent = text => ({ text, getAction: () => "android.intent.action.SEND", getType: () => "text/plain", getDataString: () => null, close() {}, [Symbol.dispose]() {} });
  const feed = host.launches();
  const second = host.launches();
  await assert.rejects(second[Symbol.asyncIterator]().next(), { code: "SYSTEM_POLICY" });
  const next = feed[Symbol.asyncIterator]().next();
  const [listener] = fixture.listeners;
  fixture.queue.push(intent("a note"), intent("kept for next reader"));
  listener.impl.onLaunch();
  const { value } = await next;
  assert.deepEqual([value.text, value.files, value.urls, value.args], ["a note", [], [], []]);
  await feed.close();
  assert.equal(fixture.listeners.size, 0);

  const reopened = host.launches();
  const next2 = await reopened[Symbol.asyncIterator]().next();
  assert.equal(next2.value.text, "kept for next reader");
  await reopened.close();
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

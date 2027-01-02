// @lapisui/app on Linux:
// 1. the pure helpers (POSIX locale → Locale, Exec quoting, autostart text, file URIs, arguments of a launch);
// 2. end to end: test/linux/app-main.ts built with `lith build` (dev and release, platform condition lith-linux), run in a
//    private desktop session (xdg-desktop-portal 1.22 + gtk backend, URL handler script) against the host's real
//    systemd timedate1 on the system bus. Ground truth: the URL the handler was launched with, `busctl` for the time zone
//    (timedate1) and the portal's clock-format, the autostart file on disk, and `busctl status` for the absent file manager.
//    Needs Linux, busctl, Xvfb, dbus-daemon, the portal tools; otherwise reported NOT RUN, never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  autostartEntry, autostartStatusOf, clockFor, clockOf, entryName, execWord, fileUri, languageOf, launchTargets, measurementOf, tagOf, zoneOf,
} from "../src/host/linux-map.ts";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { buildLinuxProgram } from "../../../tests/linux-env/harness.mjs";
import { sessionSkip, startSession } from "../../../tools/platform-env/linux-session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("POSIX locale variables map onto the Locale contract", () => {
  assert.equal(tagOf("de_DE.UTF-8@euro"), "de-DE");
  assert.equal(tagOf("C"), null);
  assert.equal(tagOf("C.UTF-8"), null);
  assert.equal(tagOf("POSIX"), null);
  assert.equal(languageOf({ LANG: "de_DE.UTF-8" }), "de-DE");
  assert.equal(languageOf({ LC_ALL: "fr_CA.UTF-8", LANG: "de_DE.UTF-8" }), "fr-CA");
  assert.equal(languageOf({ LANGUAGE: "pt_BR:en", LANG: "de_DE.UTF-8" }), "pt-BR");
  assert.equal(languageOf({}, ["LANG=ja_JP.UTF-8"]), "ja-JP", "the system locale when the session sets none");
  assert.equal(languageOf({ LANG: "C" }), "en-US");
  assert.deepEqual(["en_US", "en_GB", "de_DE", "pt_LR"].map(l => measurementOf({ LANG: l }, tagOf(l))), ["us", "uk", "metric", "us"]);
  assert.equal(measurementOf({}, "en"), null);
  assert.equal(measurementOf({}, "en-Latn-US"), "us");
  assert.equal(measurementOf({}, "en-Latn-GB"), "uk");
  assert.equal(measurementOf({}, "en-Latn"), null);
  assert.equal(measurementOf({}, "en-u-hc-h24"), null);
  assert.equal(measurementOf({}, "zh-Hans-CN"), "metric");
  assert.equal(clockFor("en-Latn-US"), false);
  assert.equal(clockFor("en-Latn-GB"), true);
  assert.deepEqual([":Europe/Berlin", "UTC", "EST5EDT,M3.2.0,M11.1.0", undefined].map(zoneOf), ["Europe/Berlin", "UTC", null, null]);
  assert.deepEqual(["24h", "12h", "x", undefined].map(clockOf), [true, false, null, null]);
  assert.deepEqual(["en-US", "en-GB", "en", "de-DE", "es-MX", "es-ES", "ja-JP", "ko-KR"].map(clockFor), [false, true, false, true, false, true, true, false]);
});

test("autostart entries and file URIs are well formed", () => {
  assert.equal(entryName("My App/1"), "My-App-1");
  assert.equal(entryName("..."), "app");
  assert.deepEqual(["笔记", "日历 2", "a\"b`c^d{e~f", "../x"].map(entryName), ["笔记", "日历-2", "a-b-c-d-e-f", "x"]);
  assert.equal(execWord("/usr/bin/app"), "/usr/bin/app");
  assert.equal(execWord("two words"), '"two words"');
  assert.equal(execWord('a"b$c'), '"a\\\\"b\\\\$c"'); // quoted for Exec, then as a string of the file
  assert.equal(execWord("100%"), '"100%%"');
  assert.equal(autostartEntry("app", "/opt/my app/run", ["--bg"]), '[Desktop Entry]\nType=Application\nName=app\nExec="/opt/my app/run" --bg\nX-GNOME-Autostart-enabled=true\n');
  assert.deepEqual([undefined, "[Desktop Entry]\nExec=x\n", "[Desktop Entry]\nHidden=true\n", "X-GNOME-Autostart-enabled=false\n"].map(autostartStatusOf), ["disabled", "enabled", "disabled", "disabled"]);
  assert.equal(fileUri("/tmp/a b#c?d%e"), "file:///tmp/a%20b%23c%3Fd%25e");
  assert.deepEqual(launchTargets(["myapp://open?x=1", "myapp:foo", "file:///a%20b", "file:///%zz", "file://host/a b", "/a b", "rel", "gone", "file:///gone", "--flag", ""], "/w", p => ["/a b", "/w/rel", "/w/"].includes(p)),
    { files: ["/a b", "/a b", "/w/rel"], urls: ["myapp://open?x=1", "myapp:foo"] });
});

const skip = sessionSkip(["portal"]);

/** busctl on the real system bus → the string value ("s \"Europe/Berlin\"" → Europe/Berlin). */
function systemString(dest, path, iface, name) {
  const r = spawnSync("busctl", ["--system", "get-property", dest, path, iface, name], { encoding: "utf8" });
  return r.status === 0 ? JSON.parse(r.stdout.trim().slice(2)) : undefined;
}

const zone = process.platform === "linux" ? systemString("org.freedesktop.timedate1", "/org/freedesktop/timedate1", "org.freedesktop.timedate1", "Timezone") : undefined;

for (const mode of ["dev", "release"]) {
  test(`a lith program uses the real portal, timedate1 and XDG paths through @lapisui/app (${mode})`, { skip: skip || (zone === undefined ? "NOT RUN: no org.freedesktop.timedate1 on the system bus" : false) }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/app-main.ts", mode, name: "app" });
    const session = await startSession(["portal"]);
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      const env = { ...session.env, LANG: "de_DE.UTF-8" };
      for (const k of ["LC_ALL", "LC_MESSAGES", "LANGUAGE", "LC_MEASUREMENT", "TZ", "FLATPAK_ID", "SNAP_NAME", "SNAP_INSTANCE_NAME", "APPIMAGE", "XDG_CACHE_HOME"]) delete env[k];
      const item = join(session.dir, "hello.txt");
      writeFileSync(item, "hi\n");
      const run = spawnSync(built.exe, ["myapp://open?x=1", item], { env, encoding: "utf8", timeout: 60000 });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);

      // ground truth for the clock: what the real portal answers for clock-format (no schema in the private session: unknown)
      const read = session.busctl("call", "org.freedesktop.portal.Desktop", "/org/freedesktop/portal/desktop", "org.freedesktop.portal.Settings", "ReadOne", "ss", "org.gnome.desktop.interface", "clock-format");
      const setting = read.status === 0 ? read.stdout.match(/"(\d\dh)"/)?.[1] : undefined;
      const hour24 = clockOf(setting) ?? clockFor("de-DE");
      const dirs = [join(session.dir, "data/app"), join(session.dir, "home/.cache/app"), join(session.dir, "run/app")].join(" ");
      assert.equal(run.stdout, [
        "info null bare",
        `dirs ${dirs}`,
        "openUrl true",
        "openUrl file UNSUPPORTED_OPTION",
        ...[" \tFiLe:///etc/hostname", "content://x/1", "\u0001JavaScript:1", "in\ntent://x", "not a url"].map(url => `openUrl ${JSON.stringify(url)} UNSUPPORTED_OPTION`),
        "openSettings UNSUPPORTED_OS",
        `locale de-DE ${zone} ${hour24} metric`,
        "watch true",
        "autostart before disabled",
        "autostart on enabled",
        "autostart now enabled",
        "deepLink myapp://open?x=1",
        `openItem 1 hello.txt 3 "hi\\n"`,
        "reveal UNSUPPORTED_OS",
        "badge NOT_IMPLEMENTED",
        "single true",
        "review UNSUPPORTED_OS",
        "alert UNSUPPORTED_OS UNSUPPORTED_OS",
        "",
      ].join("\n"), run.stderr);

      assert.notEqual(session.busctl("status", "org.freedesktop.FileManager1").status, 0, "ground truth: no file manager on this bus");
      assert.deepEqual(await session.waitOpened(1), ["https://example.org/open?a=1&b=2"]);
      for (const d of dirs.split(" ")) assert.ok(existsSync(d), d);
      const entry = join(session.dir, "cfg/autostart/app.desktop");
      assert.equal(readFileSync(entry, "utf8"), `[Desktop Entry]\nType=Application\nName=app\nExec=${built.exe} --background "two words"\nX-GNOME-Autostart-enabled=true\n`);

      const off = spawnSync(built.exe, ["off"], { env, encoding: "utf8", timeout: 30000 });
      assert.equal(off.stdout, "autostart off disabled\n", off.stderr);
      assert.equal(existsSync(entry), false);
    } finally {
      await session.stop();
      built.cleanup();
    }
  });
}

test("N-07 desktop entry rejects embedded record separators in any field", () => {
  for (const sep of ["\r", "\n", "\r\n"]) {
    const bad = "file" + sep + "Hidden=true";
    assert.throws(() => autostartEntry(bad, "app", []));
    assert.throws(() => autostartEntry("app", bad, []));
    assert.throws(() => autostartEntry("app", "app", [bad]));
  }
});

test("openUrl without a session bus rejects with PlatformError UNSUPPORTED_OS", async () => {
  const { openUrl } = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "@lapisui/core/window-runtime": "export const currentLifecycle = () => undefined;",
    "@typelith/bindgen-dbus/portal": true,
    "./bus.js": `import { dbus } from "lith:ffi"; export const sessionBus = () => Promise.reject(new dbus.DBusError("org.freedesktop.DBus.Error.NoServer", "no session bus"));`,
    "../gen/linux.gen.js": "export class OpenURI {}",
    "./linux-autostart.js": "export const autostartStatus = () => {}, setAutostart = () => {};",
    "./linux-files.js": "export const deepLinks = () => {}, dirs = () => {}, info = () => {}, openItems = () => {}, revealFile = () => {};",
    "./linux-locale.js": "export const locale = () => {}, watchLocale = () => {};",
    "./linux-instance.js": "export const acquireSingleInstance = () => {};",
  }, {});
  await assert.rejects(openUrl("https://example.org"), { name: "PlatformError", code: "UNSUPPORTED_OS" });
});

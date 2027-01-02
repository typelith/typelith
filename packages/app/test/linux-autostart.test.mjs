// The autostart entry on Linux had another file name for a program with a Chinese name: that entry is still the program's to see and end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { autostartEntry, entryName, oldEntryName } from "../src/host/linux-map.ts";

test("the entry an earlier version wrote is seen, and goes with autostart.set; one of another program stays", async t => {
  const config = mkdtempSync(join(tmpdir(), "lith-autostart-")), dir = join(config, "autostart"), old = join(dir, "app.desktop");
  t.after(() => rmSync(config, { recursive: true, force: true }));
  mkdirSync(dir);
  const exec = "/opt/笔记", { autostart } = await importWithStubs(new URL("../src/host/linux-autostart.ts", import.meta.url), {
    "lith:process": `export const env = { XDG_CONFIG_HOME: state.config }, execPath = state.exec;`,
    "lith:os": `export const homedir = () => state.config;`,
    "./linux-files.js": `export const appName = () => state.name, oldAppName = () => state.old, launchPath = () => state.exec;`,
  }, { config, exec, name: entryName("笔记"), old: oldEntryName("笔记") });
  for (const enable of [false, true]) {
    writeFileSync(old, autostartEntry("app", exec, ["--hidden"]));
    assert.equal(await autostart.get(), true);
    await autostart.set(enable);
    assert.equal(await autostart.get(), enable);
    assert.deepEqual(readdirSync(dir), enable ? ["笔记.desktop"] : []);
  }
  await autostart.set(false);
  writeFileSync(old, autostartEntry("app", exec + "本", []));
  assert.equal(await autostart.get(), false);
  await autostart.set(false);
  assert.ok(existsSync(old), "another program's");
});

test("an entry the user turned off stays off", async t => {
  const config = mkdtempSync(join(tmpdir(), "lith-autostart-")), dir = join(config, "autostart"), path = join(dir, "app.desktop");
  t.after(() => rmSync(config, { recursive: true, force: true }));
  mkdirSync(dir);
  const { autostart } = await importWithStubs(new URL("../src/host/linux-autostart.ts", import.meta.url), {
    "lith:process": `export const env = { XDG_CONFIG_HOME: state.config }, execPath = "/opt/app";`,
    "lith:os": `export const homedir = () => state.config;`,
    "./linux-files.js": `export const appName = () => "app", oldAppName = () => null, launchPath = () => "/opt/app";`,
  }, { config });
  const off = autostartEntry("app", "/opt/app", []) + "Hidden=true\n";
  writeFileSync(path, off);
  await assert.rejects(autostart.set(true), { code: "SYSTEM_POLICY" });
  assert.equal(await autostart.get(), false);
  assert.equal(readFileSync(path, "utf8"), off);
});

test("without a runtime directory the temporary directory is in the user's cache, not under a name anyone can take in /tmp", async t => {
  const home = mkdtempSync(join(tmpdir(), "lith-dirs-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { dirs } = await importWithStubs(new URL("../src/host/linux-files.ts", import.meta.url), {
    "lith:fs": `export { existsSync, mkdirSync, statSync } from "node:fs"; export const file = 0;`,
    "lith:os": `export const homedir = () => state.home, tmpdir = () => "/tmp";`,
    "lith:path": `export { basename, join, resolve } from "node:path";`,
    "lith:process": `export const env = {}, execPath = "/opt/app", argv = [], cwd = () => "/";`,
    "@typelith/bindgen-dbus/bus": `export const sessionBus = async () => ({});`,
    "@typelith/bindgen-dbus/errors": `export const busError = e => e, withBusError = f => f();`,
    "@typelith/bindgen-dbus/service": `export const sandboxId = () => null, programName = () => "app";`,
    "../gen/linux.gen.js": `export class FileManager1 {}`,
  }, { home });
  assert.equal((await dirs()).temp, join(home, ".cache/app/tmp"));
});

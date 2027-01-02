// An AppImage on Linux is mounted somewhere else at every start: what starts it again is the image.
import { test } from "node:test";
import assert from "node:assert/strict";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";

const files = (execPath, env) => importWithStubs(new URL("../src/host/linux-files.ts", import.meta.url), {
  "lith:process": `export const { execPath, env } = state, argv = [], cwd = () => "/";`,
  "lith:os": `export const homedir = () => "/home/u", tmpdir = () => "/tmp";`,
  "@typelith/bindgen-dbus/bus": `export const sessionBus = async () => ({});`,
  "@typelith/bindgen-dbus/errors": `export const busError = e => e, withBusError = f => f();`,
  "@typelith/bindgen-dbus/service": `export const sandboxId = () => null, programName = () => state.execPath.split("/").at(-1);`,
  "../gen/linux.gen.js": `export class FileManager1 {}`,
}, { execPath, env });

test("two mounts of an image are one program, and a program it starts is not the image", async () => {
  const image = "/home/u/Notes.AppImage";
  for (const mount of ["/tmp/.mount_a", "/tmp/.mount_b"]) {
    const host = await files(mount + "/usr/bin/notes", { APPIMAGE: image, APPDIR: mount });
    assert.deepEqual([host.launchPath(), host.appInfo().packaging, host.appName()], [image, "bundle", "notes"]);
  }
  const child = await files("/usr/bin/other", { APPIMAGE: image, APPDIR: "/tmp/.mount_a" });
  const named = await files("/opt/笔记", {});
  assert.deepEqual([named.appName(), named.oldAppName(), child.oldAppName()], ["笔记", "app", null]);
  assert.deepEqual([child.launchPath(), child.appInfo().packaging], ["/usr/bin/other", "bare"]);
});

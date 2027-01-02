// @lapisui/share on Linux: test/linux/share-main.ts built with `lith build`
// (dev and release, platform condition lith-linux) and run in a private desktop session (xdg-desktop-portal 1.22 + the gtk
// backend, a mailto handler script registered in mimeapps.list). Ground truth: the mailto: URIs the handler was really
// launched with by the portal's Email.ComposeEmail. Needs Linux, busctl, Xvfb, dbus-daemon and the portal tools; otherwise
// reported NOT RUN, never passed.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { bodyOf, hasContent } from "../src/host/linux-map.ts";
import { importWithStubs } from "../../lapis-capability-types/test/support/stub-host.mjs";
import { buildLinuxProgram } from "../../../tests/linux-env/harness.mjs";
import { sessionSkip, startSession } from "../../../tools/platform-env/linux-session.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("a payload maps to the mail body", () => {
  assert.equal(hasContent({}), false);
  assert.equal(hasContent({ text: "" }), false);
  assert.equal(hasContent({ url: "https://x" }), true);
  assert.equal(bodyOf({ title: "t", text: "a", url: "https://x" }), "a\n\nhttps://x");
  assert.equal(bodyOf({ url: "https://x" }), "https://x");
  assert.equal(bodyOf({ text: "a\ud800" }), "a\ufffd", "the bus is UTF-8");
});

test("cancelling the Email portal returns null", async () => {
  const host = await importWithStubs(new URL("../src/host/linux.ts", import.meta.url), {
    "lith:ffi": "export const dbus = { variant: (s, v) => ({ signature: s, value: v }) };",
    "lith:fs": "export const open = async () => { throw new Error('unused'); };",
    "@lapisui/core/window-runtime": "export const windowClosing = () => undefined;",
    "./linux-attachments.js": "export const validFiles = () => true; export class Attachments { paths = []; async stage() {} submitted() {} async close() {} }",
    "@typelith/bindgen-dbus/errors": "export const busError = e => e;",
    "@typelith/bindgen-dbus/portal": "export const PORTAL = '', PORTAL_PATH = '', responseError = () => undefined, portalRequest = async () => ({ code: 1 });",
    "../gen/linux.gen.js": "export class Email {}",
  }, {});
  assert.equal(await host.share({ text: "hi", fallback: "email" }), null);
});

const skip = sessionSkip(["portal"]);

for (const mode of ["dev", "release"]) {
  test(`a lith program shares through the real Email portal (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/share-main.ts", mode, name: "share" });
    const session = await startSession(["portal"]);
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      const run = spawnSync(built.exe, [], { env: session.env, encoding: "utf8", timeout: 60000 });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);
      const submitted = '{"status":"submitted","channel":"email","target":null}';
      assert.equal(run.stdout, `canShare false false true false true\nshare ${submitted}\nprepared ${submitted}\nattachment ${submitted}\nclosed UNSUPPORTED_OPTION\nempty UNSUPPORTED_OPTION\nunasked UNSUPPORTED_OPTION Linux has no share sheet: pass fallback: "email" to share by mail\n`, run.stderr);
      const opened = await session.waitOpened(3);
      assert.equal(opened.length, 3);
      const mail = new URL(opened.pop());
      assert.equal(mail.protocol, "mailto:");
      const path = mail.searchParams.get("attachment");
      assert.ok(path.startsWith(session.env.XDG_RUNTIME_DIR + "/lapis-email-"));
      const file = new URL(path, "file:///");
      assert.equal(file.protocol, "file:");
      assert.ok(file.pathname.endsWith("/sample.txt"));
      assert.equal(readFileSync(file, "utf8"), "hello");
      assert.deepEqual(opened, [
        "mailto:?subject=Hello%20%26%20%3Cyou%3E&body=line%20one%0A%0Ahttps%3A%2F%2Fexample.org%2Fp%3Fq%3D1",
        "mailto:?subject=Prepared&body=body%20only",
      ]);
    } finally {
      await session.stop();
      built.cleanup();
    }
  });
}

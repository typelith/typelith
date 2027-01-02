// @lapisui/keychain on Linux:
// a `lith build` program (dev and release, platform condition lith-linux) runs one step per invocation against the REAL
// gnome-keyring (Secret Service, DH session) on a private session bus with private XDG directories (never the user's keyring);
// the keyring is read and written independently with secret-tool (libsecret) and busctl as ground truth.
// Needs dbus-daemon, gnome-keyring-daemon, secret-tool and busctl; otherwise NOT RUN (skipped, never passed), with the command below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Session, build, find, missing } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LITH = resolve(PKG, "../..");
const DAEMON = find("dbus-daemon");
const KEYRING = find("gnome-keyring-daemon");
const SECRET_TOOL = find("secret-tool");
const BUSCTL = find("busctl");
const skipBus = process.platform !== "linux" ? "Linux only" : missing([["dbus-daemon", DAEMON, "put it on PATH"]]);
const skip = process.platform !== "linux" ? "Linux only" : missing([
  ["dbus-daemon", DAEMON, "put it on PATH"], ["gnome-keyring-daemon", KEYRING, "put it on PATH"],
  ["secret-tool", SECRET_TOOL, "libsecret on PATH"], ["busctl", BUSCTL, "systemd"],
]);
const SCHEMA = ["xdg:schema", "org.lapis.keychain.Password", "service", "lapis-test"];

for (const mode of ["dev", "release"]) {
  test(`a lith program stores, reads and deletes secrets in the real gnome-keyring (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      copyFileSync(join(PKG, "test/linux/keychain-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "keychain");
      await session.startBus(DAEMON);
      const control = join(session.work, "run/keyring");
      // The password on stdin makes a login collection, the only kind that can be locked.
      session.start("sh", ["-c", "printf test-only | \"$0\" \"$@\"", KEYRING, "--unlock", "--foreground", "--components=secrets", "--control-directory", control]);
      await session.waitName("org.freedesktop.secrets");
      // the in-memory `session` collection is the default first
      const alias = session.busctl("call", "org.freedesktop.secrets", "/org/freedesktop/secrets", "org.freedesktop.Secret.Service", "SetAlias", "so", "default", "/org/freedesktop/secrets/collection/session");
      assert.equal(alias.status, 0, alias.stderr);
      const run = (step) => {
        const r = session.run(exe, [step]);
        assert.equal(r.status, 0, `${step}: ${r.error ?? ""}\n${r.stdout}\n${r.stderr}`);
        return r.stdout;
      };
      const lookup = (...attrs) => session.run(SECRET_TOOL, ["lookup", ...attrs]);

      assert.equal(run("set"), "stored\n");
      assert.equal(lookup(...SCHEMA, "account", "alice").stdout, "hunter3", "secret-tool reads what the program wrote (and the second write replaced the first)");
      const items = session.busctl("tree", "org.freedesktop.secrets").stdout.match(/collection\/session\/\d+/g) ?? [];
      assert.equal(items.length, 2, `one item per account: ${items}`);

      // an item written by another client (secret-tool) is read by the program: the attributes are the interface
      assert.equal(session.run(SECRET_TOOL, ["store", "--label", "external", ...SCHEMA, "account", "carol"], "from secret-tool").status, 0);
      const got = run("get");
      assert.equal(got, "password hunter3\nblob 000102ff\nas text CORRUPT\nmissing null\nother service null\n");

      assert.equal(run("delete"), "password after delete null\n");
      assert.equal(lookup(...SCHEMA, "account", "alice").stdout, "");
      assert.equal(lookup(...SCHEMA, "account", "carol").stdout, "from secret-tool", "deleting two accounts left the third alone");
      assert.equal(run("unsupported"), "biometric UNSUPPORTED_OS UNSUPPORTED_OS\n");

      const key = run("keys");
      assert.match(key, /^keychain 04[0-9a-f]{128}\n$/);
      assert.equal(run("sign"), key, "a fresh process uses the same key");
      const names = session.busctl("tree", "org.freedesktop.secrets").stdout.match(/collection\/session\/\d+/g) ?? [];
      assert.equal(names.length, 2, "Carol and one signing key");
      const attributes = names.map(path => session.busctl("get-property", "org.freedesktop.secrets",
        "/org/freedesktop/secrets/" + path, "org.freedesktop.Secret.Item", "Attributes").stdout);
      assert.equal(attributes.filter(a => a.includes("org.lapis.keychain.SigningKey")).length, 1);
      assert.equal(run("remove-key"), "KEY_INVALIDATED\n");

      // The session collection cannot be locked.
      const login = "/org/freedesktop/secrets/collection/login";
      const service = (...args) => session.busctl("call", "org.freedesktop.secrets", "/org/freedesktop/secrets",
        "org.freedesktop.Secret.Service", ...args);
      assert.equal(service("SetAlias", "so", "default", login).status, 0);
      assert.match(run("keys"), /^keychain 04[0-9a-f]{128}\n$/);
      assert.equal(service("Lock", "ao", "1", login).status, 0);
      assert.match(session.busctl("get-property", "org.freedesktop.secrets", login, "org.freedesktop.Secret.Collection", "Locked").stdout, /b true/);
      assert.equal(run("sign-error"), "LOCKED LOCKED\n");
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test(`without a Secret Service the program gets UNSUPPORTED_OS, and a keyring without a default needs a prompt it cannot get (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    const session = new Session();
    try {
      copyFileSync(join(PKG, "test/linux/keychain-main.ts"), join(root, "main.ts"));
      const exe = await build(root, LITH, mode, "keychain");
      await session.startBus(DAEMON);
      const r = session.run(exe, ["absent"]);
      assert.equal(r.status, 0, `${r.error ?? ""}\n${r.stdout}\n${r.stderr}`);
      assert.equal(r.stdout, "no service UNSUPPORTED_OS\n");
      const noSigning = session.run(exe, ["sign-error"]);
      assert.equal(noSigning.status, 0, noSigning.stderr);
      assert.equal(noSigning.stdout, "UNSUPPORTED_OS UNSUPPORTED_OS\n");
      session.start(KEYRING, ["--start", "--foreground", "--components=secrets"]);
      await session.waitName("org.freedesktop.secrets");
      const n = session.run(exe, ["nodefault"]);
      assert.equal(n.status, 0, `${n.error ?? ""}\n${n.stdout}\n${n.stderr}`);
      assert.equal(n.stdout, "no default keyring, read null no error\nno default keyring, deny PERMISSION_DENIED\nno default keyring, allow USER_CANCELLED\n", "no prompter on the bus: gnome-keyring dismisses the prompt");
    } finally {
      await session.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("without a Secret Service on a private bus, keychain, signing and biometric report UNSUPPORTED_OS", { skip: skipBus }, async () => {
  const root = mkdtempSync(join(PKG, "test", ".e2e-"));
  const session = new Session();
  try {
    copyFileSync(join(PKG, "test/linux/keychain-main.ts"), join(root, "main.ts"));
    const exe = await build(root, LITH, "dev", "keychain");
    await session.startBus(DAEMON);
    for (const [step, expected] of [
      ["absent", "no service UNSUPPORTED_OS\n"],
      ["sign-error", "UNSUPPORTED_OS UNSUPPORTED_OS\n"],
      ["unsupported", "biometric UNSUPPORTED_OS UNSUPPORTED_OS\n"],
    ]) {
      const r = session.run(exe, [step]);
      assert.equal(r.status, 0, `${step}: ${r.error ?? ""}\n${r.stdout}\n${r.stderr}`);
      assert.equal(r.stdout, expected);
    }
  } finally {
    await session.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

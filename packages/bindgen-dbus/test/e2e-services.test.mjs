// End to end: a program built with `lith build` (dev and release) whose `lith bindgen dbus` modules and
// @typelith/bindgen-dbus (fds, exported objects, Secret Service sessions) run in lith:native:dbus (crates/lith-dbus, in the toolchain's
// Linux liblith.a) against REAL services on a private session bus: the real xdg-desktop-portal (Trash.TrashFile takes an fd
// and trashes the file), the real gnome-keyring (Secret Service, plain and DH), and the program's own exported object.
// Needs dbus-daemon, xdg-desktop-portal and gnome-keyring-daemon on PATH, and cargo; with any of them missing the tests are reported as skipped (NOT RUN), never passed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// @requires-archives
import { buildProgram } from "../../compiler/test/support/build-program.mjs";
import { runLith } from "../../compiler/test/support/lith.mjs";
import { startBus } from "../../../tools/platform-env/bus.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const XML = join(LITH, "tests/bindgen/dbus");

function find(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, name);
    if (dir !== "" && existsSync(p)) return p;
  }
  return undefined;
}
const DAEMON = find("dbus-daemon");
const KEYRING = find("gnome-keyring-daemon");
const PORTAL = find("xdg-desktop-portal");
const skip = process.platform !== "linux" ? "Linux only"
  : DAEMON === undefined ? "NOT RUN: no dbus-daemon (put it on PATH)"
  : PORTAL === undefined ? "NOT RUN: no xdg-desktop-portal (put it on PATH)"
  : KEYRING === undefined ? "NOT RUN: no gnome-keyring-daemon (put it on PATH)" : false;

const EXPECTED = `services up
TrashFile 1
file is gone true
Add 42
Open read from the exported object
Quit org.example.Error.Busy: not now
Volume 0.5 Title Song
remote set Volume 0.9
Volume now 0.9
Played Next
own session /session/1
sessions dh-ietf1024-sha256-aes128-cbc-pkcs7 plain true
dh read hunter2 ciphertext differs true
plain read hunter2 no parameters true
short IV refused true
done
`;

for (const mode of ["dev", "release"]) {
  test(`fds, exported objects and Secret Service sessions against the real portal and gnome-keyring (${mode})`, { skip }, async () => {
    const root = mkdtempSync(join(LITH, "lith-dbus-infra-"));
    // short paths: the keyring's control socket lives under XDG_RUNTIME_DIR
    const work = mkdtempSync("/tmp/lith-infra-");
    const children = [];
    try {
      const gen = join(root, "gen");
      for (const [xml, module, roots, extra] of [["org.freedesktop.DBus.xml", "bus", "DBus", []], ["services.xml", "infra", "Trash,Collection,Item,Player", ["--export-decls"]]]) {
        const { code, output } = await runLith(["bindgen", "dbus", join(XML, xml), "--module", module, "--roots", roots, "-o", gen, "--name", `${module}.gen.ts`, ...extra]);
        assert.equal(code, 0, output);
      }
      cpSync(join(LITH, "packages/bindgen-dbus/test/e2e-services/main.ts"), join(root, "main.ts"));
      writeFileSync(join(root, "package.json"), JSON.stringify({ name: "dbus-infra-e2e", type: "module" }));
      const project = join(root, "tsconfig.json");
      writeFileSync(project, JSON.stringify({
        extends: join(LITH, "packages/tsconfig/tsconfig.json"),
        compilerOptions: { lib: ["esnext", "lith.web", "lith"] }, files: ["main.ts"],
      }));
      const exe = join(root, "infra");
      buildProgram(["--project", project, `--${mode}`, "-o", exe, "--jobs", "4"]);

      const busDir = join(work, "b");
      mkdirSync(busDir);
      const bus = await startBus(DAEMON, busDir);
      children.push(bus.child);
      const run = join(work, "run");
      const data = join(work, "data");
      const home = join(work, "home");
      for (const d of [run, data, home]) mkdirSync(d);
      const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: bus.address, XDG_RUNTIME_DIR: run, XDG_DATA_HOME: data, HOME: home, XDG_CURRENT_DESKTOP: "lith-test" };
      children.push(spawn(PORTAL, [], { env, stdio: "ignore" }));
      children.push(spawn(KEYRING, ["--start", "--foreground", "--components=secrets"], { env, stdio: "ignore" }));
      const result = spawnSync(exe, [], { encoding: "utf8", timeout: 60000, env: { ...env, LITH_E2E_TRASH: join(work, "doomed.txt") } });
      assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
      assert.equal(result.stdout, EXPECTED, result.stderr);
    } finally {
      for (const c of children) c.kill();
      rmSync(root, { recursive: true, force: true });
      rmSync(work, { recursive: true, force: true });
    }
  });
}

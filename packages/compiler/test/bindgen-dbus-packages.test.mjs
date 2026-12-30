// The D-Bus bindings that packages ship are what `lith bindgen dbus` writes today: bindgen/linux/gen*.sh of each package runs into a
// directory beside its sources, and every file and manifest row there is compared with the committed one. Needs neither a bus nor a service.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, mkdtempDisposableSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const LITH = resolve(import.meta.dirname, "../../..");
// Whole paths: by them a change of a package's bindings finds this test (tools/gates/scope.mjs).
const GENERATED = ["packages/app/src/gen", "packages/biometrics/src/gen", "packages/bluetooth/src/gen", "packages/browser/src/gen", "packages/camera/src/gen",
  "packages/device/src/gen", "packages/keychain/src/gen", "packages/location/src/gen", "packages/notifications/src/gen", "packages/picker/src/gen",
  "packages/sensors/src/gen", "packages/share/src/gen", "packages/shortcut/src/gen", "packages/tray/src/gen"];
const skip = process.platform === "win32" ? "requires Linux or macOS: some descriptions are symbolic links" : false;
/** The D-Bus modules of a directory with generated files. */
const modules = dir => readdirSync(dir).filter(f => f.endsWith(".dbus.gen.ts")).map(f => f.replace(/\.dbus\.gen\.ts$/, "")).sort();

test("every package with D-Bus bindings is compared below", () => {
  assert.deepEqual([...new Set(globSync("packages/*/src/gen/*.dbus.gen.ts", { cwd: LITH }).map(f => f.replaceAll("\\", "/").replace(/\/[^/]+$/, "")))].sort(), GENERATED);
});

for (const generated of GENERATED) test(`${generated}: the D-Bus bindings equal a regeneration`, { skip }, () => {
  const pkg = join(LITH, generated, "../..");
  // below the package: the generator looks there for the package.json that declares @typelith/bindgen-runtime
  using out = mkdtempDisposableSync(join(pkg, ".bindgen-dbus-"));
  for (const script of globSync("bindgen/linux/gen*.sh", { cwd: pkg }).sort()) {
    const r = spawnSync("bash", [join(pkg, script), out.path], { encoding: "utf8" });
    assert.equal(r.status, 0, `${script}: ${r.stdout}${r.stderr}`);
  }
  const fresh = join(out.path, "src/gen");
  assert.deepEqual(modules(fresh), modules(join(LITH, generated)), "a module without a script in bindgen/linux");
  const again = `is not what the generator writes: run the scripts in ${generated.replace("src/gen", "bindgen/linux")}`;
  for (const file of readdirSync(fresh)) assert.equal(readFileSync(join(LITH, generated, file), "utf8"), readFileSync(join(fresh, file), "utf8"), `${generated}/${file} ${again}`);
  const rows = dir => JSON.parse(readFileSync(join(dir, "lith-native.json"), "utf8")).modules, committed = rows(pkg);
  for (const [file, row] of Object.entries(rows(out.path))) assert.deepEqual(committed[file], row, `${file} in lith-native.json ${again}`);
});

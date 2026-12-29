// The shared save target (src/host/saved-file.ts) in a program built by `lith build` against the real lith:fs. It runs on the
// build host; the Windows and Linux hosts on top of it are checked by windows.test.mjs and linux.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

for (const mode of ["dev", "release"]) {
  test(`a save target is replaced only by a finished write (${mode})`, async (t) => {
    const root = mkdtempSync(join(PKG, "test", ".e2e-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    copyFileSync(join(PKG, "test/linux/saved-file-main.ts"), join(root, "main.ts"));
    const exe = await build(root, resolve(PKG, "../.."), mode, "saved-file");
    const out = join(root, "files");
    mkdirSync(join(out, "directory"), { recursive: true });
    for (const name of ["unwritten", "partial", "midway", "written", "script", "real", "protected", "late", "edited"]) writeFileSync(join(out, name), "old");
    chmodSync(join(out, "script"), 0o755);
    chmodSync(join(out, "real"), 0o600);
    chmodSync(join(out, "protected"), 0o444);
    chmodSync(join(out, "edited"), 0o640);
    symlinkSync("directory/../real", join(out, "link"));
    symlinkSync("not-there-yet", join(out, "new-link"));
    // the superuser may write a protected file
    const refused = process.getuid?.() === 0 ? "protected written" : "protected PERMISSION_DENIED";
    assert.equal(execFileSync(exe, [out], { encoding: "utf8" }),
      [
      "unwritten closed", "partial closed", "midway source failed", "directory refused", "written written",
      "script written", "link written", "new-link UNSUPPORTED_OPTION", refused, "late INTERNAL",
      "edited 10 first edit 10", "edited 6 second 6", "unfinished INTERNAL", "closed AbortError", "read-only PERMISSION_DENIED", "",
    ].join("\n"));
    const text = (name) => readFileSync(join(out, name), "utf8");
    assert.deepEqual(["unwritten", "partial", "midway", "written"].map(text), ["old", "old", "old", "new contents"]);
    assert.deepEqual(["script", "real", "late", "edited"].map(text), ["saved through script", "saved through link", "old", "second"]);
    assert.deepEqual(["script", "real", "edited"].map(name => statSync(join(out, name)).mode & 0o777), [0o755, 0o600, 0o640], "the permission bits stay");
    assert.deepEqual(["link", "new-link"].map(name => readlinkSync(join(out, name))), ["directory/../real", "not-there-yet"], "the links stay");
    assert.deepEqual(readdirSync(out).sort(), ["directory", "edited", "late", "link", "midway", "new-link", "partial", "protected", "real", "script", "unwritten", "written"], "no temporary file is left behind");
  });
}

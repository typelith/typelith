// @lapisui/passkeys on Linux: there is no passkey API, so the Linux build reports isPasskeySupported() false and
// createPasskey / authenticatePasskey as a typed UNSUPPORTED_OS (test/linux/passkeys-main.ts built with `lith build`, dev
// and release, platform condition lith-linux, and run). No service is involved, so the program runs anywhere Linux does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isolatedEnv } from "../../../tools/platform-env/linux-session.mjs";
import { buildLinuxProgram } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skip = process.platform === "linux" ? false : "Linux only";

for (const mode of ["dev", "release"]) {
  test(`passkeys report UNSUPPORTED_OS on Linux (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/passkeys-main.ts", mode, name: "passkeys" });
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      const run = spawnSync(built.exe, [], { env: isolatedEnv(), encoding: "utf8", timeout: 30000 });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);
      assert.equal(run.stdout, "supported false\ncreate UNSUPPORTED_OS\nauthenticate UNSUPPORTED_OS\n", run.stderr);
    } finally {
      built.cleanup();
    }
  });
}

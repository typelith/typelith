import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

import { assertHost } from "./support/contracts.mjs";
import { withTargetConfig } from "./support/libraries.mjs";

const cwd = resolve(import.meta.dirname, "../../..");
const entries = ["picker", "keychain", "keychain/biometric", "keychain/signing", "device", "device/power", "device/network", "passkeys"];
const targets = ["ios", "macos", "darwin", "android", "windows", "linux", "web", "unsupported"];
/** The packages above with a macOS host of their own; its calls need a lith build. */
const macHosts = new Set(["device", "keychain", "picker"]);
for (const target of targets) {
  test(`the checker resolves all CAP-1B entries for ${target}`, async () => {
    const run = await withTargetConfig(import.meta.dirname, target, {
      extends: resolve(cwd, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { target: "esnext", module: "nodenext", types: [], noEmit: true, allowImportingTsExtensions: true },
      files: entries.map(entry => {
        const [pkg, sub = "index"] = entry.split("/");
        return resolve(cwd, `packages/${pkg}/src/${sub}.ts`);
      }),
    }, dir => spawnSync(process.execPath, ["node_modules/typescript7/bin/tsc", "-p", dir, "--listFiles"], { cwd, encoding: "utf8" }));
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const files = run.stdout.split(/\r?\n/).map(path => path.replaceAll("\\", "/"));
    for (const entry of entries) {
      const [pkg, sub] = entry.split("/");
      const shared = target === "ios" || (target === "macos" && !macHosts.has(pkg)) || (pkg !== "device" && target === "darwin");
      // every Apple build adds lith-ios or lith-macos before lith-darwin: device has no host for lith-darwin alone
      // a browser has no secret store: its build takes the stubs of keychain and keychain/biometric
      const stubbed = target === "web" && pkg === "keychain" && sub !== "signing";
      const own = (pkg === "device" && target === "darwin") || stubbed ? "unsupported" : target;
      const expected = pkg === "device" && sub === undefined ? null : (shared ? "unimplemented" : own);
      assertHost(files, pkg, expected, sub);
    }
  });
}

test("native stubs fail explicitly through the public entries", () => {
  for (const target of targets.slice(0, 6)) {
    const run = spawnSync(process.execPath, ["--conditions=lith-" + target, "--input-type=module", "-e", `
      import assert from "node:assert/strict";
      for (const entry of ${JSON.stringify(entries)}) {
        const [pkg, sub = "index"] = entry.split("/");
        // Real Linux / Android / Windows hosts need a lith build (their gen modules import .js specifiers and @typelith/bindgen-dbus / @typelith/bindgen-android / @typelith/bindgen-windows / lith:*):
        // packages/<pkg>/test/{linux,macos,android,windows}*.test.mjs run them against the real platform services.
        if (${JSON.stringify(target)} === "linux" && (pkg === "device" || pkg === "picker" || pkg === "keychain")) continue;
        if (${JSON.stringify(target)} === "macos" && ${JSON.stringify([...macHosts])}.includes(pkg)) continue;
        if (${JSON.stringify(target)} === "android") continue;
        if (${JSON.stringify(target)} === "windows" && (pkg === "device" || pkg === "picker" || pkg === "keychain" || pkg === "passkeys")) continue;
        const code = ${JSON.stringify(target)} === "darwin" && pkg === "device" ? "UNSUPPORTED_OS" : "NOT_IMPLEMENTED";
        const api = await import("./packages/" + pkg + "/src/" + sub + ".ts");
        const check = async (fn, expected) => {
          let value;
          try { value = fn(); } catch (e) { assert.ok(e instanceof api.PlatformError && e.code === expected); return; }
          if (value && typeof value[Symbol.asyncIterator] === "function") {
            await assert.rejects(value[Symbol.asyncIterator]().next(), e => e instanceof api.PlatformError && e.code === expected);
          } else {
            await assert.rejects(Promise.resolve(value), e => e instanceof api.PlatformError && e.code === expected);
          }
        };
        for (const [name, fn] of Object.entries(api)) {
          if (name === "PlatformError") continue;
          // Linux has no passkey API: the feature test answers false, the rest is UNSUPPORTED_OS (packages/passkeys/test/linux.test.mjs)
          if (${JSON.stringify(target)} === "linux" && pkg === "passkeys") {
            if (name === "available") assert.equal(await fn(), false);
            else await check(fn, "UNSUPPORTED_OS");
            continue;
          }
          await check(fn, code);
        }
      }
    `], { cwd, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
  }
});

test("a browser project needs no option for the packages' web halves", () => {
  // TypeScript refuses "./x.ts" (not "import type") unless the application sets allowImportingTsExtensions.
  const root = new URL("../../", import.meta.url), files = globSync("*/src/{host/**/{*web,unsupported,unimplemented}.ts,playback-web.ts}", { cwd: root });
  assert.ok(files.length > 20, String(files.length));
  const wrong = files.filter(file => readFileSync(new URL(file, root), "utf8").split("\n")
    .some(line => /from "\.[^"]*(?<!\.d)\.ts"/.test(line) && !/^\s*(import|export) type /.test(line)));
  assert.deepEqual(wrong, []);
});

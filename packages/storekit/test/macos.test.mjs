// The one macOS capability package that stays on Swift (StoreKit 2): packaged, ad-hoc signed app through
// tools/darwin/package.mjs (so its Swift glue and StoreKit framework audit run too), and refusal outside a bundle.
import "../../host-node/src/ts-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closedWithin, stopping } from "../../compiler/test/support/process-group.mjs";

// @requires-archives
const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const MAIN = `import * as storekit from "@lapisui/storekit";
import { PlatformError } from "@lapisui/capability-types";
const code = (e: unknown): string => e instanceof PlatformError ? e.code : String(e);
try { await storekit.products(["dev.lith.none"]); } catch (e) { console.log("products", code(e)); }
`;

test("storekit on macOS: Swift glue, framework audit and bundle refusal", { skip: process.platform === "darwin" ? false : "requires macOS", timeout: 1_200_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "lith-darwin-storekit-"));
  try {
    mkdirSync(join(dir, "node_modules/@lapisui"), { recursive: true });
    symlinkSync(resolve(LITH, "packages/storekit"), join(dir, "node_modules/@lapisui/storekit"));
    symlinkSync(resolve(LITH, "packages/lapis-capability-types"), join(dir, "node_modules/@lapisui/capability-types"));
    writeFileSync(join(dir, "package.json"), '{"name":"darwin-storekit","type":"module","dependencies":{"@lapisui/storekit":"*","@lapisui/capability-types":"*"}}\n');
    writeFileSync(join(dir, "main.ts"), MAIN);
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { lib: ["esnext", "lith.web", "lith"], customConditions: ["lith"], module: "nodenext", allowImportingTsExtensions: true, noEmit: true },
      include: ["main.ts"],
    }));
    writeFileSync(join(dir, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>probe</string><key>CFBundleIdentifier</key><string>net.lith.test.darwin-storekit</string>
<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string><key>LSUIElement</key><true/></dict></plist>`);
    const app = join(dir, "probe.app");
    let said = "";
    const packaging = spawn(process.execPath, ["--no-warnings", "--experimental-ffi", join(LITH, "tools/darwin/package.mjs"),
      "--target", "aarch64-apple-darwin", "--project", join(dir, "tsconfig.json"), "--info", join(dir, "Info.plist"), "--output", app],
      { cwd: LITH, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    {
      await using _ = stopping(packaging);
      for (const stream of [packaging.stdout, packaging.stderr]) stream.setEncoding("utf8").on("data", text => { said += text; });
      assert.ok(await closedWithin(packaging, 900_000), "the packaging takes more than 15 minutes:\n" + said);
      assert.equal(packaging.exitCode, 0, said);
      for (const [line] of said.matchAll(/^(?:STEP|.*Cargo builds) .*$/gm)) console.log(line);
      assert.doesNotMatch(said, /^\[lith\] building it/m, "the packaging of an app builds no compiler");
    }
    const loose = join(dir, "loose");
    spawnSync("cp", [join(app, "Contents/MacOS/probe"), loose]);
    spawnSync("codesign", ["--force", "--sign", "-", loose]);
    const out = spawnSync(loose, { encoding: "utf8", timeout: 60_000 });
    assert.equal(out.status, 0, `${out.signal ?? ""} ${out.stdout}${out.stderr}`);
    assert.deepEqual(out.stdout.trimEnd().split("\n"), ["products BUNDLE_REQUIRED"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

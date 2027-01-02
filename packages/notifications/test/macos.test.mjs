// @requires-archives
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildProgram, runProgram } from "../../compiler/test/support/build-program.mjs";
import { closedWithin, stopping } from "../../compiler/test/support/process-group.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const skip = process.platform === "darwin" ? false : "requires macOS";

function build(dir, main) {
  const project = join(dir, "tsconfig.json"), exe = join(dir, "program");
  writeFileSync(project, JSON.stringify({
    extends: resolve(import.meta.dirname, "../../tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] },
    files: [main],
  }));
  buildProgram(["--project", project, "--jobs", "4", "-o", exe]);
  return exe;
}

test("unbundled refusals, immediate and scheduled requests, and exit after releasing callbacks", { skip }, () => {
  using dir = mkdtempDisposableSync(join(import.meta.dirname, ".objects-"));
  const exe = build(dir.path, resolve(import.meta.dirname, "macos/objects.ts"));
  assert.equal(runProgram(exe, [], { timeout: 15000 }), "refusals checked\nrequests checked\n");
});

test("the manual alarm program builds", { skip }, () => {
  using dir = mkdtempDisposableSync(join(import.meta.dirname, ".manual-"));
  build(dir.path, resolve(import.meta.dirname, "macos/manual.ts"));
});

test("bundled notification center permission and refusal through LaunchServices", {
  skip: skip || (process.env.LITH_MACOS_OPEN === "1" ? false : "NOT RUN: macOS app interactions require a person at the desktop"),
  timeout: 1_200_000,
}, async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-notifications-bundle-"));
  const dir = tmp.path;
  mkdirSync(join(dir, "node_modules/@lapisui"), { recursive: true });
  symlinkSync(resolve(LITH, "packages/notifications"), join(dir, "node_modules/@lapisui/notifications"));
  symlinkSync(resolve(LITH, "packages/lapis-capability-types"), join(dir, "node_modules/@lapisui/capability-types"));
  writeFileSync(join(dir, "package.json"), '{"name":"notifications-bundle","type":"module","dependencies":{"@lapisui/notifications":"*","@lapisui/capability-types":"*"}}\n');
  writeFileSync(join(dir, "main.ts"), `import * as notifications from "@lapisui/notifications";
import { PlatformError } from "@lapisui/capability-types";
const code = (e: unknown): string => e instanceof PlatformError ? e.code : String(e);
console.log("permission", await notifications.getPermission());
try { await notifications.show({ id: "a", title: "t" }); console.log("shown"); } catch (e) { console.log("show", code(e)); }
await notifications.cancel("a");
const feed = await notifications.interactions();
await feed.close();
console.log("interactions closed", await notifications.canRequireAuthentication());
`);
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    extends: join(LITH, "packages/tsconfig/tsconfig.json"),
    compilerOptions: { lib: ["esnext", "lith.web", "lith"], customConditions: ["lith"], module: "nodenext", allowImportingTsExtensions: true, noEmit: true },
    include: ["main.ts"],
  }));
  writeFileSync(join(dir, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>probe</string><key>CFBundleIdentifier</key><string>net.lith.test.notifications-bundle</string>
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
  }
  const log = join(dir, "out.log");
  try {
    const opened = spawnSync("open", ["-g", "-n", "-W", "--stdout", log, "--stderr", join(dir, "err.log"), app], { encoding: "utf8", timeout: 60_000 });
    assert.equal(opened.status, 0, opened.stdout + opened.stderr + (existsSync(log) ? readFileSync(log, "utf8") : ""));
    assert.deepEqual(readFileSync(log, "utf8").trimEnd().split("\n"), ["permission prompt", "show PERMISSION_DENIED", "interactions closed false"]);
  } finally {
    spawnSync("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-u", app]);
  }
});

test("replace and cancel alarms and receive the button press in macos/manual.ts", {
  skip: skip || "NOT RUN: macOS notification delivery needs a person to grant permission and press a button",
});

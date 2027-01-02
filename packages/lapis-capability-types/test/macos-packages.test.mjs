// The macOS Objective-C capability packages built and packaged through tools/darwin/package.mjs (so its framework audit runs)
// and run without asking for any permission or LaunchServices session.
import "../../host-node/src/ts-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { closedWithin, stopping } from "../../compiler/test/support/process-group.mjs";

// @requires-archives
const LITH = resolve(import.meta.dirname, "../../..");

const MAIN = `import * as notifications from "@lapisui/notifications";
import * as biometrics from "@lapisui/biometrics";
import * as speech from "@lapisui/speech";
import * as calendar from "@lapisui/calendar/full";
import * as contacts from "@lapisui/contacts/full";
import * as location from "@lapisui/location";
import * as bluetooth from "@lapisui/bluetooth";
import { PlatformError } from "@lapisui/capability-types";
const code = (e: unknown): string => e instanceof PlatformError ? e.code : String(e);
async function main(): Promise<void> {
  try { await notifications.permission.get(); console.log("notifications ok"); } catch (e) { console.log("notifications", code(e)); }
  console.log("biometrics", await biometrics.status());
  // nothing is heard: an empty utterance, and a voice and a language no machine has
  console.log("voices", (await speech.voices()).length > 0);
  await (await speech.speak("")).finished;
  try { await (await speech.speak("x", { voiceId: "no.such.voice" })).finished; } catch (e) { console.log("voice", code(e)); }
  try { await (await speech.speak("x", { language: "zz-ZZ" })).finished; } catch (e) { console.log("language", code(e)); }
  console.log("spoken");
  // Nothing here asks for a permission, and nothing reads the user's own data: a call that would is made only while
  // the program has no grant, which is what it is then refused for.
  const events = await calendar.permission.get();
  console.log("calendar", events);
  if (events !== "granted") try { await calendar.list(0, 1000); } catch (e) { console.log("events", code(e)); }
  const where = (await location.permission.get()).state;
  console.log("location", where);
  if (where !== "granted") try { await location.current(); } catch (e) { console.log("current", code(e)); }
  const people = await contacts.permission.get();
  console.log("contacts", people);
  if (people !== "granted") try { await contacts.list(); } catch (e) { console.log("list", code(e)); }
  // a scan inside a bundle would ask the user: only the refusal outside one is taken
  try { await bluetooth.scan()[Symbol.asyncIterator]().next(); } catch (e) { console.log("scan", code(e)); }
}
await main();
`;

test("Objective-C capability packages on macOS, never asking for anything", { skip: process.platform === "darwin" ? false : "requires macOS", timeout: 1_200_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "lith-objc-packages-"));
  try {
    mkdirSync(join(dir, "node_modules/@lapisui"), { recursive: true });
    symlinkSync(resolve(LITH, "packages/notifications"), join(dir, "node_modules/@lapisui/notifications"));
    symlinkSync(resolve(LITH, "packages/biometrics"), join(dir, "node_modules/@lapisui/biometrics"));
    symlinkSync(resolve(LITH, "packages/speech"), join(dir, "node_modules/@lapisui/speech"));
    symlinkSync(resolve(LITH, "packages/calendar"), join(dir, "node_modules/@lapisui/calendar"));
    symlinkSync(resolve(LITH, "packages/contacts"), join(dir, "node_modules/@lapisui/contacts"));
    symlinkSync(resolve(LITH, "packages/location"), join(dir, "node_modules/@lapisui/location"));
    symlinkSync(resolve(LITH, "packages/bluetooth"), join(dir, "node_modules/@lapisui/bluetooth"));
    symlinkSync(resolve(LITH, "packages/lapis-capability-types"), join(dir, "node_modules/@lapisui/capability-types"));
    writeFileSync(join(dir, "package.json"), '{"name":"objc-packages","type":"module","dependencies":{"@lapisui/notifications":"*","@lapisui/biometrics":"*","@lapisui/capability-types":"*","@lapisui/speech":"*","@lapisui/calendar":"*","@lapisui/contacts":"*","@lapisui/location":"*","@lapisui/bluetooth":"*"}}\n');
    writeFileSync(join(dir, "main.ts"), MAIN);
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { lib: ["esnext", "lith.web", "lith"], customConditions: ["lith"], module: "nodenext", allowImportingTsExtensions: true, noEmit: true },
      include: ["main.ts"],
    }));
    writeFileSync(join(dir, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>probe</string><key>CFBundleIdentifier</key><string>net.lith.test.objc-packages</string>
<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string><key>LSUIElement</key><true/>
<key>NSCalendarsFullAccessUsageDescription</key><string>test</string><key>NSContactsUsageDescription</key><string>test</string><key>NSLocationUsageDescription</key><string>test</string><key>NSBluetoothAlwaysUsageDescription</key><string>test</string></dict></plist>`);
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
    const lines = out.stdout.trimEnd().split("\n");
    assert.equal(lines[0], "notifications BUNDLE_REQUIRED");
    assert.match(lines[1], /^biometrics (available|not-enrolled|locked-out|unavailable)$/);
    const at = lines.findIndex((line) => line.startsWith("location "));
    assert.match(lines[at] ?? lines.join("\n"), /^location (prompt|denied|restricted)$/);
    lines.splice(at, 1);
    assert.deepEqual(lines.slice(2), ["voices true", "voice UNSUPPORTED_OPTION", "language UNSUPPORTED_OPTION", "spoken",
      "calendar prompt", "events PERMISSION_DENIED", "current PERMISSION_DENIED", "contacts prompt", "list PERMISSION_DENIED",
      "scan BUNDLE_REQUIRED"], lines.join("\n"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The macOS hosts of the capability packages in a packaged, ad-hoc signed app (tools/darwin/package.mjs, so its audit of
// declared frameworks runs too). Nothing here asks the user anything: permission is only read, a notice without it is
// refused, and biometrics only asks whether a policy could be evaluated.
import "../../host-node/src/ts-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closedWithin, stopping } from "../../compiler/test/support/process-group.mjs";

// @requires-archives
const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const MAIN = `import * as notifications from "@lapisui/notifications";
import * as biometrics from "@lapisui/biometrics";
import * as speech from "@lapisui/speech";
import * as calendar from "@lapisui/calendar/full";
import * as contacts from "@lapisui/contacts/full";
import * as storekit from "@lapisui/storekit";
import * as location from "@lapisui/location";
import * as bluetooth from "@lapisui/bluetooth";
import { execPath } from "lith:process";
import { PlatformError } from "@lapisui/capability-types";
const code = (e: unknown): string => e instanceof PlatformError ? e.code : String(e);
async function main(): Promise<void> {
  try {
    console.log("permission", await notifications.getPermission());
    try { await notifications.show({ id: "a", title: "t" }); console.log("shown"); } catch (e) { console.log("show", code(e)); }
    await notifications.cancel("a");
    const feed = await notifications.interactions();
    await feed.close();
    console.log("interactions closed", await notifications.canRequireAuthentication());
  } catch (e) { console.log("notifications", code(e)); }
  console.log("biometrics", await biometrics.status());
  // nothing is heard: an empty utterance, and a voice and a language no machine has
  console.log("voices", (await speech.listVoices()).length > 0);
  await (await speech.speak("")).finished;
  try { await (await speech.speak("x", { voiceId: "no.such.voice" })).finished; } catch (e) { console.log("voice", code(e)); }
  try { await (await speech.speak("x", { language: "zz-ZZ" })).finished; } catch (e) { console.log("language", code(e)); }
  console.log("spoken");
  // Nothing here asks for a permission, and nothing reads the user's own data: a call that would is made only while
  // the program has no grant, which is what it is then refused for.
  const events = await calendar.getPermission();
  console.log("calendar", events);
  if (events !== "granted") try { await calendar.listEvents(0, 1000); } catch (e) { console.log("events", code(e)); }
  const where = (await location.getPermission()).state;
  console.log("location", where);
  if (where !== "granted") try { await location.current(); } catch (e) { console.log("current", code(e)); }
  const people = await contacts.getPermission();
  console.log("contacts", people);
  if (people !== "granted") try { await contacts.listContacts(); } catch (e) { console.log("list", code(e)); }
  // the store is only reached from outside a bundle, where it is refused before anything is asked of it
  if (!execPath.includes(".app/Contents/MacOS/")) {
    // a scan inside a bundle would ask the user: only the refusal outside one is taken
    try { await bluetooth.scan(); } catch (e) { console.log("scan", code(e)); }
    try { await storekit.products(["dev.lith.none"]); } catch (e) { console.log("products", code(e)); }
  }
}
await main();
`;

test("capability packages on macOS, never asking for anything", { skip: process.platform === "darwin" ? false : "requires macOS", timeout: 1_200_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "lith-darwin-"));
  try {
    mkdirSync(join(dir, "node_modules/@lapisui"), { recursive: true });
    for (const [name, p] of [["notifications", "notifications"], ["biometrics", "biometrics"], ["speech", "speech"], ["calendar", "calendar"], ["contacts", "contacts"], ["storekit", "storekit"], ["location", "location"], ["bluetooth", "bluetooth"], ["capability-types", "lapis-capability-types"]]) symlinkSync(join(LITH, "packages", p), join(dir, "node_modules/@lapisui", name));
    writeFileSync(join(dir, "package.json"), '{"name":"darwin-packages","type":"module","dependencies":{"@lapisui/notifications":"*","@lapisui/biometrics":"*","@lapisui/capability-types":"*","@lapisui/speech":"*","@lapisui/calendar":"*","@lapisui/contacts":"*","@lapisui/storekit":"*","@lapisui/location":"*","@lapisui/bluetooth":"*"}}\n');
    writeFileSync(join(dir, "main.ts"), MAIN);
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      extends: join(LITH, "packages/tsconfig/tsconfig.json"),
      compilerOptions: { lib: ["esnext", "lith.web", "lith"], customConditions: ["lith"], module: "nodenext", allowImportingTsExtensions: true, noEmit: true },
      include: ["main.ts"],
    }));
    writeFileSync(join(dir, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>probe</string><key>CFBundleIdentifier</key><string>net.lith.test.darwin-packages</string>
<key>CFBundlePackageType</key><string>APPL</string><key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>1.0</string><key>LSUIElement</key><true/>
<key>NSCalendarsFullAccessUsageDescription</key><string>test</string><key>NSContactsUsageDescription</key><string>test</string><key>NSLocationUsageDescription</key><string>test</string><key>NSBluetoothAlwaysUsageDescription</key><string>test</string></dict></plist>`);
    const app = join(dir, "probe.app");
    let said = "";
    const packaging = spawn(process.execPath, ["--no-warnings", "--experimental-ffi", join(LITH, "tools/darwin/package.mjs"),
      "--target", "aarch64-apple-darwin", "--project", join(dir, "tsconfig.json"), "--info", join(dir, "Info.plist"), "--output", app],
      { cwd: LITH, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    {
      // it starts compilers and linkers, which end with it
      await using _ = stopping(packaging);
      for (const stream of [packaging.stdout, packaging.stderr]) stream.setEncoding("utf8").on("data", text => { said += text; });
      assert.ok(await closedWithin(packaging, 900_000), "the packaging takes more than 15 minutes:\n" + said);
      assert.equal(packaging.exitCode, 0, said);
      for (const [line] of said.matchAll(/^(?:STEP|.*Cargo builds) .*$/gm)) console.log(line);
      assert.doesNotMatch(said, /^\[lith\] building it/m, "the packaging of an app builds no compiler");
    }
    const run = (exe) => {
      const out = spawnSync(exe, { encoding: "utf8", timeout: 60_000 });
      assert.equal(out.status, 0, `${out.signal ?? ""} ${out.stdout}${out.stderr}`);
      return out.stdout.trimEnd().split("\n");
    };
    // through LaunchServices, as a user starts it: a process started from an ssh session has no notification center
    const log = join(dir, "out.log");
    const opened = spawnSync("open", ["-g", "-n", "-W", "--stdout", log, "--stderr", join(dir, "err.log"), app], { encoding: "utf8", timeout: 60_000 });
    assert.equal(opened.status, 0, opened.stdout + opened.stderr + (existsSync(log) ? readFileSync(log, "utf8") : ""));
    const bundled = readFileSync(log, "utf8").trimEnd().split("\n");
    assert.deepEqual(bundled.slice(0, 3), ["permission prompt", "show PERMISSION_DENIED", "interactions closed false"], bundled.join("\n"));
    assert.match(bundled[3], /^biometrics (available|not-enrolled|locked-out|unavailable)$/);
    // what the machine says about location (off, or never asked) is its own
    const at = bundled.findIndex((line) => line.startsWith("location "));
    assert.match(bundled[at] ?? bundled.join("\n"), /^location (prompt|denied|restricted)$/);
    bundled.splice(at, 1);
    assert.deepEqual(bundled.slice(4), ["voices true", "voice UNSUPPORTED_OPTION", "language UNSUPPORTED_OPTION", "spoken",
      "calendar prompt", "events PERMISSION_DENIED", "current PERMISSION_DENIED", "contacts prompt", "list PERMISSION_DENIED"], bundled.join("\n") + readFileSync(join(dir, "err.log"), "utf8"));
    // the same executable outside a bundle must report it, not die of the framework's exception
    const loose = join(dir, "loose");
    spawnSync("cp", [join(app, "Contents/MacOS/probe"), loose]);
    spawnSync("codesign", ["--force", "--sign", "-", loose]);
    const outside = run(loose);
    assert.equal(outside[0], "notifications BUNDLE_REQUIRED");
    assert.deepEqual(outside.slice(-2), ["scan BUNDLE_REQUIRED", "products BUNDLE_REQUIRED"], outside.join("\n"));
  } finally {
    // the bundle was registered by `open`: leave no entry behind
    spawnSync("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-u", join(dir, "probe.app")]);
    rmSync(dir, { recursive: true, force: true });
  }
});

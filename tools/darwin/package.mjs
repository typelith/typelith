#!/usr/bin/env node
// Run in the repository root with an assembled Node host prefix. See.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { darwinTarget } from "../../packages/compiler/src/driver/packaging/mobile.ts";
import { prepareStyles } from "../lapis/app-project.mjs";
import { toolchain } from "../lib/toolchain.mjs";
import { install, audit, run } from "./shards.mjs";
import { auditLibraries, auditUsageStrings, synthesize, validateProfile } from "./privacy.mjs";
import { sidecars } from "./sidecars.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

const keys = ["target", "project", "output", "info", "mode", "identity", "profile", "entitlements", "reasons", "resources", "assets"];
const { values: args } = parseArgs({ options: Object.fromEntries(keys.map(k => [k, { type: "string" }])) });
const target = darwinTarget(args.target);
if (!target || !args.project || !args.info || !args.output)
  throw Error("expected --target <rust-triple> --project tsconfig.json --info Info.plist --output <new path>");
const mode = args.mode ?? "local";
const ios = target.os === "ios";
const device = target.sdkName === "iphoneos";
const provision = mode !== "local";
const store = mode === "distribution";
if (provision && (!device || !args.profile || !args.identity || args.identity === "-"))
  throw Error("device signing requires --identity and --profile");
if (!provision && (args.profile || args.identity || args.entitlements)) throw Error("local mode cannot provision");
if (store && !args.assets) throw Error("distribution requires --assets Assets.xcassets with AppIcon");
const output = resolve(args.output);
if (!output.endsWith(store ? ".xcarchive" : ".app") || existsSync(output)) throw Error("expected a new " + (store ? ".xcarchive" : ".app"));
const text = (cmd, ...argv) => execFileSync(cmd, argv, { encoding: "utf8" }).trim();
const plist = file => JSON.parse(text("plutil", "-convert", "json", "-o", "-", file));
function writePlist(path, data) {
  execFileSync("plutil", ["-convert", "xml1", "-o", path, "-"], { input: JSON.stringify(data) });
  run("plutil", ["-lint", path]);
}
const info = plist(args.info);
const name = info.CFBundleExecutable;
const bundle = info.CFBundleIdentifier;
if (!/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(name ?? "") || !/^[\w-]+(?:\.[\w-]+)+$/.test(bundle ?? "")
    || info.CFBundlePackageType !== "APPL" || !info.CFBundleVersion || !info.CFBundleShortVersionString)
  throw Error("invalid bundle metadata");
if (ios) {
  info.MinimumOSVersion = target.deploymentTarget;
  info.CFBundleSupportedPlatforms = [device ? "iPhoneOS" : "iPhoneSimulator"];
  info.UILaunchScreen ??= {};
  info.UIApplicationSceneManifest ??= { UIApplicationSupportsMultipleScenes: false };
} else {
  for (const key of ["LSRequiresIPhoneOS", "UIApplicationSceneManifest", "UIRequiredDeviceCapabilities",
    "UISupportedInterfaceOrientations", "UILaunchScreen", "MinimumOSVersion"]) delete info[key];
  info.LSMinimumSystemVersion = target.deploymentTarget;
}

let last = performance.now();
function step(what) {
  const now = performance.now();
  console.log(`STEP ${what} ${((now - last) / 1000).toFixed(1)} s`);
  last = now;
}

mkdirSync(dirname(output), { recursive: true });
const stage = mkdtempSync(join(dirname(output), ".package-"));
try {
  const archive = join(stage, name + ".xcarchive");
  const app = join(store ? join(archive, "Products/Applications") : stage, name + ".app");
  const contents = ios ? app : join(app, "Contents");
  const resources = ios ? app : join(contents, "Resources");
  const exe = join(ios ? app : join(contents, "MacOS"), name);
  mkdirSync(dirname(exe), { recursive: true });
  mkdirSync(resources, { recursive: true });
  let entitlements;
  if (provision) {
    const file = join(app, "embedded.mobileprovision");
    cpSync(args.profile, file);
    const xml = execFileSync("security", ["cms", "-D", "-i", file]);
    // Dates and certificate data in a CMS payload cannot be converted by plutil -convert json.
    const profile = JSON.parse(execFileSync("python3", ["-c", `import json, plistlib, sys, hashlib
p = plistlib.loads(sys.stdin.buffer.read())
p["ExpirationDate"] = p["ExpirationDate"].isoformat() + "Z"
p["certs"] = [hashlib.sha1(cert).hexdigest().upper() for cert in p["DeveloperCertificates"]]
print(json.dumps(p, default=str))`], { input: xml }));
    if (!profile.certs.includes(args.identity.toUpperCase())) throw Error("use a certificate SHA-1 from this profile");
    entitlements = validateProfile(profile, mode, bundle, args.entitlements ? plist(args.entitlements) : {});
    writePlist(join(stage, "sign.plist"), entitlements);
  }
  const { prefix } = toolchain();
  await prepareStyles();
  step("preparation");
  const providers = install(prefix, target);
  step("runtime");
  const uses = providers.flatMap(d => d.privacy);
  if (args.reasons) uses.push(...JSON.parse(readFileSync(args.reasons, "utf8")));
  const privacy = synthesize(target.rustTriple, uses);
  const requirements = join(stage, "requirements.json");
  const lith = nativeLith();
  step("compiler");
  execFileSync(lith, ["build", "--requirements", requirements,
    "--project", resolve(args.project), "--release", "--target", target.rustTriple, "-o", exe],
    { stdio: "inherit", env: { ...process.env, LITH_HOME: prefix } });
  step("program");
  const needs = JSON.parse(readFileSync(requirements, "utf8"));
  if (!sidecars(exe, resources, store ? join(archive, "dSYMs") : stage) && store) throw Error("distribution requires dSYM generation");
  // Rust members carry embedded bitcode for cross-language inlining (liblith.toml).
  // The App Store rejects iOS executables that still contain an __LLVM segment.
  const bitcode = () => /segname __LLVM\b/.test(text("otool", "-l", exe));
  if (ios && bitcode()) run("xcrun", ["bitcode_strip", "-r", exe, "-o", exe]);
  if (ios && bitcode()) throw Error("executable still contains bitcode: " + exe);
  audit(exe, target, uses, needs);
  auditLibraries(text("otool", "-L", exe), needs);
  auditUsageStrings(info, needs);
  if (args.resources) {
    for (const name of ["PrivacyInfo.xcprivacy", "Info.plist", "_CodeSignature", "embedded.mobileprovision"])
      if (existsSync(join(args.resources, name))) throw Error("reserved bundle resource " + name);
    cpSync(args.resources, resources, { recursive: true, force: false, errorOnExist: true });
  }
  if (args.assets) {
    const partial = join(stage, "Assets.plist");
    run("xcrun", ["actool", args.assets, "--compile", resources, "--platform", target.sdkName,
      "--minimum-deployment-target", target.deploymentTarget, "--app-icon", "AppIcon",
      "--output-partial-info-plist", partial, "--target-device", ios ? "iphone" : "mac"]);
    Object.assign(info, plist(partial));
  }
  writePlist(join(contents, "Info.plist"), info);
  writePlist(join(resources, "PrivacyInfo.xcprivacy"), privacy);
  if (store) {
    const metadata = join(archive, "Info.plist");
    writePlist(metadata, { ArchiveVersion: 2, Name: name, SchemeName: name, ApplicationProperties: {
      ApplicationPath: "Applications/" + basename(app), CFBundleIdentifier: bundle,
      CFBundleVersion: info.CFBundleVersion, CFBundleShortVersionString: info.CFBundleShortVersionString,
      SigningIdentity: args.identity, Team: entitlements["com.apple.developer.team-identifier"] } });
    run("plutil", ["-insert", "CreationDate", "-date", new Date().toISOString().split(".")[0] + "Z", metadata]);
  }
  run("codesign", ["--force", "--sign", args.identity ?? "-", ...(provision ? ["--entitlements", join(stage, "sign.plist")] : []), app]);
  run("codesign", ["--verify", "--deep", "--strict", app]);
  const symbols = join(stage, name + ".app.dSYM");
  if (!store && existsSync(symbols)) renameSync(symbols, output + ".dSYM");
  renameSync(store ? archive : app, output);
  step("bundle");
  console.log("PASS", target.rustTriple, mode, output, device && !provision ? "(link/sign check only, not installable)" : "");
} finally {
  rmSync(stage, { recursive: true, force: true });
}

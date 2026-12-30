// Mobile target resolution, app-bundle emission, and Android APK packaging glue for `driver/build.ts`.
import type { ReadonlyFileSystem } from "../../fe/index.ts";
import { packageApk } from "../packaging/apk.ts";
import type { NativeRequirements } from "../project/app-modules.ts";
import type { DriverHost } from "../host.ts";
import { parseAppConfig, type AppConfig } from "../project/lith-config.ts";
import {
  androidFirmware, apkUsageProblem, bundleFiles, entryFormFor, MEDIA_CONFIG, mobileTarget, weaveCallbacks,
  type DeploymentTarget,
} from "../packaging/mobile.ts";
import { rustTriple } from "../project/prefix.ts";
import { linuxMusl } from "../toolchain/toolchain.ts";
import { type TargetOs, tripleOs } from "../../util/target.ts";

export const ALL_TARGET_TRIPLES = [
  "aarch64-linux-android",
  "aarch64-apple-ios",
  "aarch64-apple-darwin",
  "x86_64-unknown-linux-gnu",
  "x86_64-pc-windows-msvc",
] as const;

export interface MobileCliHost extends DriverHost {
  readonly frontendFs: ReadonlyFileSystem;
  readonly assetDirectory: (dir: string) => string[];
  removeDir(path: string): void;
  resolvePath(path: string): string;
  stderr(text: string): void;
}

export function mobileFlagProblem(
  command: string,
  flags: ReadonlyMap<string, string | boolean>,
  hasNamed: boolean,
): string | undefined {
  const str = (k: string): string | undefined => {
    const v = flags.get(k);
    return typeof v === "string" ? v : undefined;
  };
  if (flags.has("--all-targets") && (command !== "check" || flags.has("--target") || flags.has("--lib"))) {
    return "--all-targets requires check without --target or --lib";
  }
  if (flags.has("--bundle-app") && (command !== "build" || flags.has("--from"))) {
    return "--bundle-app requires build from source";
  }
  if (flags.has("--apk")) {
    const problem = apkUsageProblem(command, flags.has("--from"), str("--emit"), str("--target"), str("--entry"), str("-o"));
    if (problem !== undefined) return problem;
  }
  if (hasNamed && (flags.has("--from") || (command !== "build" && command !== "check"))) {
    return "named entries require build or check";
  }
  if (flags.has("--entry")) {
    if (command !== "build" || flags.has("--from") || str("--emit") === "hir") {
      return "--entry applies only to building ll, obj or a final artifact from source";
    }
    const form = str("--entry");
    if (form !== "binary" && form !== "library") return "--entry must be binary or library";
  }
  return undefined;
}

export function resolveCrossTarget(
  host: DriverHost,
  requested: string | undefined,
  command: string,
  frontEndOnly: boolean,
  entryFlag: string | undefined,
  apkFlag: boolean,
  fail: (message: string) => never,
): { readonly os: TargetOs | undefined; readonly mobile: DeploymentTarget | undefined } {
  const os = requested === undefined ? undefined : tripleOs(requested);
  const hostTriple = rustTriple(host.platform, host.arch);
  const native = requested === hostTriple && (command === "run" || command === "watch" || (os === "linux" && frontEndOnly));
  let mobile = requested === undefined || native || (os === "linux" && !linuxMusl(requested) && host.platform !== "linux")
    ? undefined : mobileTarget(requested, entryFormFor(entryFlag, apkFlag));
  // A foreign check consults only the requested target's installed declarations.
  if (!mobile && requested && os && frontEndOnly && requested !== hostTriple) {
    mobile = { os, rust: requested, triple: requested };
  }
  if (requested !== undefined && (!os || (!mobile && !frontEndOnly && requested !== hostTriple))) {
    fail(`unsupported --target ${requested}`);
  }
  if (mobile && (command === "run" || command === "watch")) {
    fail("a cross target supports only build / check");
  }
  return { os, mobile };
}

export function loadAppBundleConfig(
  host: MobileCliHost,
  root: string,
  enabled: boolean,
  fail: (message: string) => never,
): AppConfig | undefined {
  if (!enabled) return undefined;
  const files = host.assetDirectory(root).filter(file => file.endsWith(".app.json"));
  if (files.length !== 1) fail("expected one *.app.json in " + root);
  const file = host.join(root, files[0]!);
  return parseAppConfig(file, host.frontendFs.readFileUtf8(file)!);
}

export function writeAppBundle(
  host: MobileCliHost,
  app: AppConfig,
  os: TargetOs,
  needs: NativeRequirements,
  prefix: string | undefined,
  outputPath: string,
  emit: string | undefined,
  apk: boolean,
): void {
  const dir = emit ? outputPath : outputPath + ".bundle";
  const files = bundleFiles(app, os, needs, androidFirmware(host, prefix, os === "android" && apk));
  host.mkdirp(dir);
  if (files.has(MEDIA_CONFIG)) host.mkdirp(host.join(dir, "res", "xml"));
  // A reused directory keeps nothing that an earlier build generated and this one does not
  if (!emit) for (const stale of [MEDIA_CONFIG, "BackgroundTasks.c", "PrivacyInfo.xcprivacy", "classes.dex", "lith/callbacks"]) {
    const path = host.join(dir, stale);
    if (!files.has(stale) && host.exists(path)) host.removeDir(path);
  }
  for (const [file, data] of files) host.writeFile(host.join(dir, file), data);
  if (!emit && os === "android" && !apk) weaveCallbacks(host, dir, needs.get("abstractCallbacks") ?? []);
}

export function finishApkBuild(
  host: MobileCliHost,
  apk: string,
  lib: string,
  prefix: string | undefined,
  rust: string,
  release: boolean,
  needs: NativeRequirements,
  result?: { output?: string },
  shared: readonly string[] = [],
  licenses?: string,
): void {
  packageApk(host, {
    apk,
    lib,
    shared,
    prefix,
    firmware: androidFirmware(host, prefix, true)!,
    rust,
    release,
    callbacks: needs.get("abstractCallbacks") ?? [],
    jvmClasses: needs.get("jvmClasses") ?? [],
    licenses,
  });
  if (release && host.env("LITH_ANDROID_KEYSTORE") === undefined) {
    host.stderr("warning: this release APK is signed with the local debug key. You can only install it yourself, not publish it, and a build from another machine cannot install over it. Set the keystore with LITH_ANDROID_KEYSTORE.\n");
  }
  if (result) result.output = apk;
}

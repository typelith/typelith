// Rust archive identity and LLVM deployment triple are distinct (notably iOS simulator).
import { parseFirmware, type AppConfig } from "../project/lith-config.ts";
import { encodeRequirements, type NativeRequirements } from "../project/app-modules.ts";
import { parseMethodType, shimClassName, type JType } from "../../util/jvm-signature.ts";
import { clangOf, linuxGnu, linuxMusl, targetDescription } from "../toolchain/toolchain.ts";
import type { CliHost } from "../cli-host.ts";
import type { DriverHost } from "../host.ts";
import { hashParts } from "../cache/keys.ts";
import { compareLex, type Sha256Hex } from "../../hir/ids.ts";
import type { EntryForm } from "../../emit/runtime/m5-program-units.ts";
import { MACOS_MINIMUM, type TargetOs } from "../../util/target.ts";

export interface TargetSpec {
  readonly rustTriple: string;
  readonly llvmTriple: string;
  readonly os: "macos" | "ios";
  readonly environment: "native" | "simulator";
  readonly arch: "arm64";
  readonly deploymentTarget: string;
  readonly sdkName: string;
  readonly platformId: number;
  readonly entryPolicy: EntryForm;
}

export function darwinTarget(rustTriple: string, entryPolicy: EntryForm = "binary"): TargetSpec | undefined {
  if (!["aarch64-apple-darwin", "aarch64-apple-ios-sim", "aarch64-apple-ios"].includes(rustTriple)) return undefined;
  const { os, simulator: sim } = targetDescription(rustTriple);
  const mac = os === "macos";
  const deploymentTarget = mac ? MACOS_MINIMUM : "17.0";
  return {
    rustTriple, entryPolicy, deploymentTarget, arch: "arm64",
    llvmTriple: "arm64-apple-" + (mac ? "macosx" : "ios") + deploymentTarget + (sim ? "-simulator" : ""),
    os: mac ? "macos" : "ios", environment: sim ? "simulator" : "native",
    sdkName: mac ? "macosx" : sim ? "iphonesimulator" : "iphoneos",
    platformId: mac ? 1 : sim ? 7 : 2,
  };
}


/** SDK build numbers can match across device and simulator. Only ask Xcode
 * at object build time so frontend-only checks remain portable. */
export function darwinObjectVersion(host: DriverHost, target: TargetSpec, version: Sha256Hex): Sha256Hex {
  const sdk = host.run("/usr/bin/xcrun", ["--sdk", target.sdkName, "--show-sdk-build-version"]);
  const sdkIdentity = sdk.stdout.trim();
  if (sdk.status !== 0 || !sdkIdentity) throw new Error("missing SDK build identity for " + target.sdkName + ": " + sdk.stderr);
  return hashParts("darwin:obj", [version, target.rustTriple, target.llvmTriple, target.sdkName, sdkIdentity, target.entryPolicy]);
}

/** Explicit compilation target, including GNU/Linux on either architecture (also native with a sysroot). */
export interface DeploymentTarget {
  readonly rust: string;
  readonly triple: string;
  readonly os: TargetOs;
  readonly darwin?: TargetSpec;
  readonly sdk?: string;
  /** CPU architecture of the target (selects the baseline CPU and the APK ABI directory). */
  readonly arch?: "arm64" | "x64";
}

/** The Android API level of the NDK triples: the `android.jar` binding baseline (minSdk 29). */
export const ANDROID_API = 29;
/** Rust triple → Android ABI directory name inside an APK's `lib/`. */
export const ANDROID_ABI: Readonly<Record<string, string>> = {
  "aarch64-linux-android": "arm64-v8a",
  "x86_64-linux-android": "x86_64",
};

/** An APK's shared object is a library build (the Activity's System.loadLibrary + nativeStart reach lith_ts_main). */
export function entryFormFor(flag: string | undefined, apk: boolean): EntryForm {
  return flag === "library" || apk ? "library" : "binary";
}

/**
 * The Android firmware shipped in the toolchain prefix (`lib/lith/android/firmware`): its `.java` sources and
 * `firmware.json` { application, components (manifest XML, `@LABEL@` = the app's name), sources (directories of `.java`),
 * optional? (classes that an APK carries only when a module of the program requires them: `requires.jvmClasses`) }.
 */
export interface AndroidFirmware {
  readonly dir: string;
  readonly application: string;
  /** The module whose `run` runs a background task: the entry the compiler writes for each task imports it. */
  readonly backgroundRunner: string | undefined;
  readonly components: readonly string[];
  readonly sources: readonly string[];
  readonly optional: readonly string[];
}

/** Reads the firmware descriptor when `wanted` (an APK build); a missing or malformed one is an error naming the file. */
export function androidFirmware(host: DriverHost, prefix: string | undefined, wanted: boolean): AndroidFirmware | undefined {
  if (!wanted) return undefined;
  const dir = host.join(prefix ?? host.env("LITH_HOME") ?? "", "lib", "lith", "android", "firmware");
  const file = host.join(dir, "firmware.json");
  if (!host.exists(file)) throw new Error(`Android firmware description not found: ${file} (lib/lith/android/firmware in the toolchain prefix)`);
  return { dir, ...parseFirmware(file, new TextDecoder().decode(host.readFile(file))) };
}

/** Why `--apk` cannot apply to this invocation (undefined: fine). */
export function apkUsageProblem(command: string, from: boolean, emit: string | undefined, target: string | undefined, entry: string | undefined, out: string | undefined): string | undefined {
  if (command !== "build" || from || emit !== undefined || target === undefined || ANDROID_ABI[target] === undefined) {
    return "--apk applies only to a source build of one Android target (--target aarch64-linux-android or x86_64-linux-android) and cannot be used with --emit";
  }
  if (entry === "binary") return "--apk needs --entry library (already the default)";
  return out === undefined ? "--apk needs -o <output.apk>" : undefined;
}

export function mobileTarget(rust: string, form: EntryForm = "binary"): DeploymentTarget | undefined {
  if (linuxGnu(rust) || linuxMusl(rust)) return { rust, triple: rust, os: "linux", arch: rust.startsWith("x86_64") ? "x64" : "arm64" };
  if (rust === "aarch64-linux-android") return { rust, triple: `aarch64-linux-android${ANDROID_API}`, os: "android", arch: "arm64" };
  if (rust === "x86_64-linux-android") return { rust, triple: `x86_64-linux-android${ANDROID_API}`, os: "android", arch: "x64" };
  const darwin = darwinTarget(rust, form);
  return darwin && { rust, triple: darwin.llvmTriple, os: darwin.os, sdk: darwin.sdkName, darwin };
}

export function mobileLinker(host: CliHost, target: DeploymentTarget, linux?: { prefix: string; sysroot: string }, prefix?: string): { linker: string; linkerFlags: string[] } {
  const flags = [`--target=${target.triple}`];
  if (target.os === "linux" && linux) {
    const gnu = linuxGnu(target.rust);
    if (gnu) {
      flags.push(`--sysroot=${linux.sysroot}`, "-fuse-ld=lld", "-Wl,--dynamic-linker=" + gnu.interpreter);
    } else {
      flags.push(`--sysroot=${linux.sysroot}`, "-fuse-ld=lld", "-static", `-L${host.join(linux.sysroot, "usr", "lib")}`);
    }
    return { linker: clangOf(host, linux.prefix, true), linkerFlags: flags };
  }
  if (target.os === "android") {
    const ndk = host.env("ANDROID_NDK_HOME") ?? host.env("ANDROID_NDK_ROOT");
    if (!ndk) throw new Error("Android linking needs ANDROID_NDK_HOME");
    const tag = host.platform === "darwin" ? "darwin-x86_64" : host.platform === "win32" ? "windows-x86_64" : "linux-x86_64";
    const base = host.join(ndk, "toolchains", "llvm", "prebuilt", tag);
    const sysroot = host.join(base, "sysroot");
    // No NDK has programs for Linux on arm64: there our own clang links, with the libraries of the NDK's
    const own = host.platform === "linux" && host.arch === "arm64" ? clangOf(host, prefix ?? "", true) : undefined;
    const linker = own ?? host.join(base, "bin", host.platform === "win32" ? "clang.exe" : "clang");
    if (!host.exists(sysroot) || !host.exists(linker)) throw new Error(`Android NDK is missing ${sysroot} or ${linker}`);
    // Some host clang builds omit PT_INTERP even for a dynamic Android PIE.
    flags.push(`--sysroot=${sysroot}`, "-fuse-ld=lld", "-Wl,--dynamic-linker=/system/bin/linker64", "-Wl,-z,max-page-size=16384");
    if (own) {
      const clang = host.join(base, "lib", "clang");
      flags.push(`-resource-dir=${host.join(clang, host.cacheFs.list(clang)[0]!.name)}`);
    }
    return { linker, linkerFlags: flags };
  }
  if (!target.sdk) throw new Error("no cross linker for " + target.rust);
  const sdk = target.sdk;
  const result = host.run("/usr/bin/xcrun", ["--sdk", sdk, "--show-sdk-path"]);
  if (result.status !== 0 || !result.stdout.trim()) throw new Error(`Darwin SDK ${sdk} not found: ${result.stderr}`);
  return { linker: "/usr/bin/clang", linkerFlags: [...flags, "-isysroot", result.stdout.trim()] };
}
function xml(value: string): string {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error("invalid XML text");
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

const plist = (body: string): string => '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' + body + '</dict></plist>\n';
const string = (value: string): string => "<string>" + xml(value) + "</string>";
const array = (values: readonly string[]): string => "<array>" + values.map(string).join("") + "</array>";

/** `<name>`, or `<name>:<attribute>=<value>` (maxSdkVersion, usesPermissionFlags). A module that needs the permission without the limit wins. */
function usesPermissions(permissions: readonly string[]): string[] {
  const attributes = new Map<string, string>();
  for (const permission of permissions) {
    const match = /^([\w.]+)(?::(maxSdkVersion|usesPermissionFlags)=(\w+))?$/.exec(permission);
    if (!match) throw new Error("invalid permission " + permission);
    const [, name, key, value] = match;
    const attribute = key === undefined ? "" : ` android:${key}="${value}"`;
    attributes.set(name!, attributes.has(name!) && attributes.get(name!) !== attribute ? "" : attribute);
  }
  return [...attributes].map(([name, attribute]) => `<uses-permission android:name="${name}"${attribute}/>`);
}

export const MEDIA_CONFIG = "res/xml/cleartext_media.xml";

/** Files consumed by the app host. All fragments are synthesized from structured fields. */
export function bundleFiles(app: AppConfig, os: TargetOs, needs: NativeRequirements, firmware?: AndroidFirmware): Map<string, string> {
  const files = new Map<string, string>();
  const tasks = app.backgroundTasks;
  if (tasks.length && os !== "android" && os !== "ios") throw new Error("background tasks require Android or iOS");
  // Each platform takes its own part of what the config accepts: Android no `-`, Apple no `_`
  const id = os === "android" ? /^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/ : os === "ios" || os === "macos" ? /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/ : undefined;
  if (id && !id.test(app.id)) throw new Error(`invalid app id for ${os}: ${app.id}`);
  files.set("native-requirements.json", encodeRequirements(needs));
  if (os === "ios" || os === "macos") {
    let body = "<key>CFBundleIdentifier</key>" + string(app.id) + "<key>CFBundleName</key>" + string(app.name);
    if (app.schemes.length) body += "<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key>" + array(app.schemes) + "</dict></array>";
    if (app.requiredCapabilities.length) body += "<key>UIRequiredDeviceCapabilities</key>" + array(app.requiredCapabilities);
    const reasons = new Map<string, string>();
    for (const [key, reason] of app.permissions) {
      const name = key.startsWith("NS") ? key : "NS" + key[0]!.toUpperCase() + key.slice(1) + "UsageDescription";
      if (!/^NS[A-Za-z0-9]+UsageDescription$/.test(name) || reasons.has(name)) throw new Error("invalid permission " + key);
      reasons.set(name, reason);
      body += "<key>" + name + "</key>" + string(reason);
    }
    for (const key of needs.get("infoPlist") ?? []) if (!reasons.has(key)) throw new Error("missing purpose string " + key);
    if (tasks.length) {
      body += "<key>BGTaskSchedulerPermittedIdentifiers</key>" + array(tasks.map(t => t.id)) +
        "<key>UIBackgroundModes</key>" + array([...new Set(tasks.map(t => t.kind === "refresh" ? "fetch" : "processing"))]);
      files.set("BackgroundTasks.c", [
        "struct LithTask { const char *id, *entry, *kind; };",
        "const struct LithTask LithBackgroundTasks[] = {",
        ...tasks.map(t => '  {"' + t.id + '", "' + t.entry + '", "' + t.kind + '"},'),
        "  {0, 0, 0}", "};", "",
      ].join("\n"));
    }
    files.set("Info.plist", plist(body));
    const privacy = new Map<string, string[]>();
    for (const use of needs.get("requiredReasonUse") ?? []) {
      const [api, reason, extra] = use.split(":");
      if (!api || !reason || extra !== undefined) throw new Error("invalid requiredReasonUse " + use);
      privacy.set(api, [...(privacy.get(api) ?? []), reason]);
    }
    files.set("PrivacyInfo.xcprivacy", plist("<key>NSPrivacyAccessedAPITypes</key><array>" +
      [...privacy].map(([api, reasons]) => "<dict><key>NSPrivacyAccessedAPIType</key>" + string(api) +
        "<key>NSPrivacyAccessedAPITypeReasons</key>" + array(reasons) + "</dict>").join("") + "</array>"));
  }
  if (os === "android") {
    const lines = ['<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="' + xml(app.id) + '">'];
    lines.push(...usesPermissions(needs.get("permissions") ?? []));
    for (const feature of app.requiredCapabilities) lines.push('<uses-feature android:name="' + xml(feature) + '" android:required="true"/>');
    lines.push(`<uses-sdk android:minSdkVersion="${ANDROID_API}"/>`);
    // package visibility (API 30+): `requires.queries` = `action:<intent action>` | `package:<name>` → <queries>
    const queries = needs.get("queries") ?? [];
    if (queries.length) {
      lines.push("<queries>");
      for (const q of queries) {
        const [kind, name, extra] = q.split(":");
        if (!name || extra !== undefined || (kind !== "action" && kind !== "package")) throw new Error("invalid query " + q);
        lines.push(kind === "action" ? '<intent><action android:name="' + xml(name) + '"/></intent>' : '<package android:name="' + xml(name) + '"/>');
      }
      lines.push("</queries>");
    }
    // The firmware's descriptor (firmware.json, shipped with its sources) names the Application class and the Activity that host the
    // program; the driver knows neither.
    const label = ' android:label="' + xml(app.name) + '"';
    const media = app.cleartextMedia;
    const policy = media ? ' android:networkSecurityConfig="@xml/cleartext_media"' : "";
    // Lith's NaN-boxed 48-bit pointer limit rejects Android 11+ ARM64 TBI / Scudo tagged heap pointers (top byte 0xb4).
    lines.push('<application' + (firmware ? ' android:name="' + xml(firmware.application) + '"' : "") + label + ' android:allowNativeHeapPointerTagging="false"' + policy + '>');
    if (media) {
      const hasNetworks = media === "local-network" || media.some(rule => rule.includes("/"));
      // Android includes the apex in includeSubdomains and cannot express local ranges.
      // Give the player the original rules for the stricter checks.
      lines.push('<meta-data android:name="android.cleartextMedia" android:value="' + (media === "local-network" ? media : "hosts:" + media.join(",")) + '"/>');
      const domains = new Map<string, boolean>();
      if (!hasNetworks) for (const host of media) {
        const name = host.replace(/^\*\./, "");
        domains.set(name, host !== name || domains.get(name) === true);
        // URL.getHost() retains IPv6 brackets, while the HTTP client may strip them.
        if (name.includes(":")) domains.set("[" + name + "]", false);
      }
      const rules = [...domains].map(([name, sub]) => `<domain includeSubdomains="${sub}">${name}</domain>`).join("\n");
      files.set(MEDIA_CONFIG, `<network-security-config>\n<base-config cleartextTrafficPermitted="${hasNetworks}"/>\n` +
        (hasNetworks ? "" : '<domain-config cleartextTrafficPermitted="true">\n' + rules + '\n</domain-config>\n') + '</network-security-config>\n');
    }
    const activityFilters: string[] = [];
    if (app.schemes.length) {
      activityFilters.push('<intent-filter><action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/><category android:name="android.intent.category.BROWSABLE"/>' +
        app.schemes.map(s => '<data android:scheme="' + xml(s) + '"/>').join("") + '</intent-filter>');
    }
    for (const action of app.shareTypes.length ? ["SEND", "SEND_MULTIPLE"] : []) {
      activityFilters.push(`<intent-filter><action android:name="android.intent.action.${action}"/><category android:name="android.intent.category.DEFAULT"/>` +
        app.shareTypes.map(t => `<data android:mimeType="${t}"/>`).join("") + "</intent-filter>");
    }
    const filterXml = activityFilters.join("");
    for (const component of firmware?.components ?? []) {
      lines.push(component.replaceAll("@LABEL@", () => xml(app.name)).replaceAll("@INTENT_FILTERS@", () => filterXml));
    }
    if (!firmware && app.schemes.length) {
      lines.push('<activity android:name=".MainActivity" android:exported="true"><intent-filter>',
        '<action android:name="android.intent.action.VIEW"/><category android:name="android.intent.category.DEFAULT"/>',
        '<category android:name="android.intent.category.BROWSABLE"/>');
      for (const scheme of app.schemes) lines.push('<data android:scheme="' + xml(scheme) + '"/>');
      lines.push("</intent-filter></activity>");
    }
    // Components: `kind:name` or `kind:name:attr=val;...` (kinds: service, activity, receiver, provider).
    // Entries sharing (kind, name) merge so subentries can add actions / exported without duplicate manifest tags.
    const comps = new Map<string, { kind: string; name: string; exported: boolean; authorities?: string; permission?: string; process?: string; backgroundTasks?: boolean; grantUriPermissions: boolean; actions: string[]; foregroundTypes: string[] }>();
    for (const component of needs.get("components") ?? []) {
      const first = component.indexOf(":");
      if (first <= 0) throw new Error("invalid component " + component);
      const kind = component.slice(0, first);
      if (!["service", "activity", "receiver", "provider"].includes(kind)) throw new Error("invalid component " + component);
      const rest = component.slice(first + 1);
      const second = rest.indexOf(":");
      const name = second < 0 ? rest : rest.slice(0, second);
      if (!name || !/^[\w.$]+$/.test(name)) throw new Error("invalid component " + component);
      const key = `${kind}:${name}`;
      const entry = comps.get(key) ?? { kind, name, exported: false, grantUriPermissions: false, actions: [], foregroundTypes: [] };
      if (second >= 0) {
        const opts = rest.slice(second + 1);
        if (!opts) throw new Error("invalid component " + component);
        for (const pair of opts.split(";")) {
          const eq = pair.indexOf("=");
          if (eq <= 0) throw new Error("invalid component " + component);
          const k = pair.slice(0, eq);
          const v = pair.slice(eq + 1);
          if (k === "exported" && (v === "true" || v === "false")) entry.exported = entry.exported || v === "true";
          else if (k === "authorities" && kind === "provider" && v) entry.authorities = v.replaceAll("@PACKAGE@", app.id);
          else if (k === "permission" && v) entry.permission = v;
          else if (k === "process" && /^:?[A-Za-z_]\w*(\.\w+)*$/.test(v) && (!entry.process || entry.process === v)) entry.process = v;
          else if (k === "backgroundTasks" && kind === "service" && v === "true") entry.backgroundTasks = true;
          else if (k === "grantUriPermissions" && kind === "provider" && (v === "true" || v === "false")) entry.grantUriPermissions = entry.grantUriPermissions || v === "true";
          else if (k === "foregroundServiceType" && kind === "service" && /^\w+$/.test(v)) { if (!entry.foregroundTypes.includes(v)) entry.foregroundTypes.push(v); }
          else if (k === "action" && v) { if (!entry.actions.includes(v)) entry.actions.push(v); }
          else throw new Error("invalid component " + component);
        }
      }
      if (kind === "provider" && !entry.authorities) throw new Error("provider component requires authorities: " + component);
      comps.set(key, entry);
    }
    for (const c of comps.values()) {
      let attrs = ' android:name="' + xml(c.name) + '"';
      if (c.authorities !== undefined) attrs += ' android:authorities="' + xml(c.authorities) + '"';
      if (c.permission !== undefined) attrs += ' android:permission="' + xml(c.permission) + '"';
      if (c.process !== undefined) attrs += ' android:process="' + xml(c.process) + '"';
      attrs += ' android:exported="' + (c.exported ? "true" : "false") + '"';
      if (c.foregroundTypes.length > 0) attrs += ' android:foregroundServiceType="' + c.foregroundTypes.sort().join("|") + '"';
      if (c.grantUriPermissions) attrs += ' android:grantUriPermissions="true"';
      let body = c.actions.length ? "<intent-filter>" + c.actions.sort().map(a => '<action android:name="' + xml(a) + '"/>').join("") + "</intent-filter>" : "";
      if (c.backgroundTasks) {
        if (c.permission !== "android.permission.BIND_JOB_SERVICE" || c.process !== ":task") throw new Error("invalid background task service");
        for (const task of tasks) {
          body += `<meta-data android:name="task.${xml(task.id)}" android:value="${task.androidJobId}"/>` +
            `<meta-data android:name="job.${task.androidJobId}" android:value="${xml(task.entry)}"/>`;
        }
      }
      lines.push("<" + c.kind + attrs + (body ? ">" + body + "</" + c.kind + ">" : "/>"));
    }
    lines.push("</application></manifest>", "");
    files.set("AndroidManifest.xml", lines.join("\n"));
  }
  return files;
}

function javaType(t: JType): string {
  if (t.k === "array") return javaType(t.of) + "[]";
  if (t.k === "class" && /^[\w$]+(\/[\w$]+)*$/.test(t.name)) return t.name.replaceAll("/", ".").replaceAll("$", ".");
  if (t.k === "prim" && t.d !== "V") return { Z: "boolean", B: "byte", C: "char", S: "short", I: "int", J: "long", F: "float", D: "double" }[t.d];
  throw new Error("invalid callback argument");
}

// requires.abstractCallbacks contains JVM owner#method(descriptor)V (class override),
// owner@method(descriptor)V (interface forwarded method), or owner~method(descriptor)V (interface no-op stub).
// The host supplies a listener via the same Proxy used for interface callbacks.
export function callbackSources(callbacks: readonly string[]): Map<string, string> {
  const groups = new Map<string, { iface: boolean; methods: { signature: string; call: string; spec: string }[]; stubs: string[] }>();
  for (const spec of callbacks) {
    const match = /^([\w$/]+)([#@~])([A-Za-z_]\w*)(\(.*\)V)$/.exec(spec);
    if (!match || !/^[\w$]+(\/[\w$]+)*$/.test(match[1]!)) throw new Error("invalid abstract callback " + spec);
    const owner = match[1]!;
    const sep = match[2]!;
    const method = match[3]!;
    const args = parseMethodType(match[4]!).params.map((t, i) => javaType(t) + " a" + i);
    const signature = "void " + method + "(" + args.join(", ") + ")";
    const group = groups.get(owner) ?? { iface: sep !== "#", methods: [], stubs: [] };
    if (sep !== "#") group.iface = true;
    if (sep === "~") group.stubs.push(signature);
    else group.methods.push({ signature, call: method + "(" + args.map((_, i) => "a" + i).join(", ") + ")", spec });
    groups.set(owner, group);
  }
  const sources = new Map<string, string>();
  for (const [owner, group] of groups) {
    const methods = [...group.methods].sort((a, b) => compareLex(a.spec, b.spec)); // the order jvm-weave.ts numbers the listeners in
    const name = shimClassName(owner);
    const clause = group.iface ? " implements " : " extends ";
    const lines = ["package lith.callbacks;", "public final class " + name + clause + owner.replaceAll("/", ".").replaceAll("$", ".") + " {",
      "  public interface Listener {", ...methods.map(m => "    " + m.signature + ";"), "  }",
      "  private final Listener listener;", "  public " + name + "(Listener value) { listener = value; }"];
    if (methods.length > 1) {
      // one single-method interface per method: a constructor of functions (bindgen projects each as a TS callback)
      methods.forEach((m, i) => lines.push("  public interface Listener" + i + " {", "    " + m.signature + ";", "  }"));
      lines.push("  private static final class Fan implements Listener {",
        ...methods.map((_, i) => "    private final Listener" + i + " f" + i + ";"),
        "    Fan(" + methods.map((_, i) => "Listener" + i + " f" + i).join(", ") + ") { " + methods.map((_, i) => "this.f" + i + " = f" + i + ";").join(" ") + " }",
        ...methods.map((m, i) => "    public " + m.signature + " { f" + i + "." + m.call + "; }"), "  }",
        "  public " + name + "(" + methods.map((_, i) => "Listener" + i + " f" + i).join(", ") + ") { listener = new Fan(" + methods.map((_, i) => "f" + i).join(", ") + "); }");
    }
    for (const { signature, call } of methods) {
      lines.push("  @Override public " + signature + " { listener." + call + "; }");
    }
    for (const signature of group.stubs.sort()) {
      lines.push("  @Override public " + signature + " {}");
    }
    sources.set(name, [...lines, "}", ""].join("\n"));
  }
  return sources;
}

/**
 * On Windows, build-tools ships d8 / apksigner as `.bat` wrappers, which a process spawn without a shell cannot start;
 * there the driver runs the jar each wrapper runs.
 */
const BAT_JARS: Readonly<Record<string, { readonly jar: string; readonly java: (jar: string) => readonly string[] }>> = {
  d8: { jar: "d8.jar", java: jar => ["-cp", jar, "com.android.tools.r8.D8"] },
  apksigner: { jar: "apksigner.jar", java: jar => ["-jar", jar] },
};

/** The command line prefix of an SDK build tool: `$<env>`, else build-tools (`.exe` on Windows), else PATH. */
export function sdkTool(host: DriverHost, env: string, name: string): readonly string[] {
  const explicit = host.env(env);
  if (explicit) return [explicit];
  const win = host.platform === "win32";
  const jar = win ? BAT_JARS[name] : undefined;
  const dirs = [host.env("ANDROID_BUILD_TOOLS"), host.env("ANDROID_HOME") && host.join(host.env("ANDROID_HOME")!, "build-tools", host.env("ANDROID_BUILD_TOOLS_VERSION") ?? "35.0.0")];
  for (const d of dirs) {
    if (!d) continue;
    const file = jar ? host.join(d, "lib", jar.jar) : host.join(d, win ? name + ".exe" : name);
    if (host.exists(file)) return jar ? [jdkTool(host, "java"), ...jar.java(file)] : [file];
  }
  return [name]; // on PATH
}

/** A JDK tool next to javac (JAVAC, `javac.exe` on Windows) when javac is given by path, else on PATH. */
export function jdkTool(host: DriverHost, name: string): string {
  const javac = host.env("JAVAC");
  const exe = javac?.match(/javac(\.exe)?$/i);
  return javac && exe ? javac.slice(0, exe.index) + name + (exe[1] ?? "") : name;
}

/** The android.jar of an API level in the SDK. */
export function androidJar(host: DriverHost, api: number): string {
  const jar = host.join(host.env("ANDROID_HOME") ?? "", "platforms", `android-${api}`, "android.jar");
  if (!host.exists(jar)) throw new Error(`needs android.jar of android-${api} (ANDROID_HOME): ${jar}`);
  return jar;
}

/** Compiled against API 29, the baseline the callbacks were bound against. */
export async function weaveCallbacks(host: DriverHost, dir: string, callbacks: readonly string[], hostDex: string): Promise<void> {
  if (!callbacks.length) return;
  const jar = androidJar(host, ANDROID_API);
  const sources = callbackSources(callbacks);
  const java: string[] = [];
  const classes: string[] = [];
  host.mkdirp(dir);
  for (const [name, source] of sources) {
    const file = host.join(dir, name + ".java");
    host.writeFile(file, source);
    java.push(file);
    const extra = (source.match(/public interface Listener\d+ /g) ?? []).map((_, i) => `$Listener${i}.class`);
    for (const suffix of [".class", "$Listener.class", ...extra, ...(extra.length > 0 ? ["$Fan.class"] : [])]) classes.push(host.join(dir, "lith", "callbacks", name + suffix));
  }
  const compile = await host.runTool(jdkTool(host, "javac"), ["--release", "8", "-proc:none", "-classpath", jar, "-d", dir, ...java]);
  if (compile.status !== 0) throw new Error("javac: " + compile.stderr);
  const [d8, ...pre] = sdkTool(host, "D8", "d8");
  const merged = await host.runTool(d8!, [...pre, "--min-api", String(ANDROID_API), "--lib", jar, "--output", dir, hostDex, ...classes]);
  if (merged.status !== 0 || !host.exists(host.join(dir, "classes.dex"))) throw new Error("d8: " + merged.stderr);
}

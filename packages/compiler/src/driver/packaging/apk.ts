// APK assembly for `lith build --target <android triple> --apk`. Everything is the Android SDK's
// own tools, driven through DriverHost.run: javac + d8 (the fixed firmware under <prefix>/lib/lith/android/firmware, plus the
// abstract-callback shims weaveCallbacks writes), aapt2 link (binary manifest), our own stored-entry zip writer for classes.dex and
// lib/<abi>/libapp.so, zipalign (page-aligned .so) and apksigner with a debug key generated locally on first use
// (no key is ever committed or shipped in the toolchain prefix). LITH_ANDROID_KEYSTORE names the user's own keystore, with
// LITH_ANDROID_KEYSTORE_PASSWORD, LITH_ANDROID_KEY_ALIAS and LITH_ANDROID_KEY_PASSWORD.
import type { DriverHost } from "../host.ts";
import type { MobileCliHost } from "../commands/mobile.ts";
import type { NativeRequirements } from "../project/app-modules.ts";
import { ANDROID_ABI, ANDROID_API, androidFirmware, jdkTool, MEDIA_CONFIG, sdkTool, weaveCallbacks, type AndroidFirmware } from "./mobile.ts";
import { readZip } from "../../bindgen/jvm/jvm-class.ts";

/** compileSdk / targetSdk of the firmware (it uses the API 33 predictive-back and API 30 insets classes behind SDK_INT checks). */
export const ANDROID_COMPILE_SDK = 35;

import { crc32, deflate } from "#compress";
import { posixDirname } from "../../fe/spec/module-keys.ts";

/** A zip in the given order, its entries stored but those with `deflate`. Names are UTF-8; `\0` and `..` segments are rejected. */
export function writeStoredZip(entries: readonly { readonly name: string; readonly data: Uint8Array; readonly deflate?: boolean }[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const { name, data: raw, deflate: pack = false } of entries) {
    if (name.includes("\0") || name.startsWith("/") || name.split("/").includes("..")) throw new Error("invalid zip entry name " + name);
    const n = enc.encode(name);
    const crc = crc32(raw);
    // A zlib stream without its header and checksum
    const data = pack ? deflate(raw).slice(2, -4) : raw;
    const method = pack ? 8 : 0;
    const local = new Uint8Array(30 + n.length);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, pack ? 20 : 10, true); l.setUint16(6, 0x0800, true); l.setUint16(8, method, true);
    l.setUint16(10, 0, true); l.setUint16(12, 0x21, true); // 1980-01-01: byte-identical output for identical inputs
    l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, raw.length, true); l.setUint16(26, n.length, true);
    local.set(n, 30);
    const central = new Uint8Array(46 + n.length);
    const c = new DataView(central.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, pack ? 20 : 10, true); c.setUint16(8, 0x0800, true); c.setUint16(10, method, true);
    c.setUint16(12, 0, true); c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, raw.length, true); c.setUint16(28, n.length, true);
    c.setUint32(42, offset, true);
    central.set(n, 46);
    locals.push(local, data);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const size = centrals.reduce((a, b) => a + b.length, 0);
  const end = new Uint8Array(22);
  const e = new DataView(end.buffer);
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  const out = new Uint8Array(offset + size + 22);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) { out.set(part, at); at += part.length; }
  return out;
}

/** The shared libraries a 64-bit ELF library asks the loader for (DT_NEEDED). */
export function neededLibraries(elf: Uint8Array): string[] {
  const view = new DataView(elf.buffer, elf.byteOffset, elf.byteLength);
  if (elf.length < 64 || view.getUint32(0) !== 0x7f454c46 || elf[4] !== 2 || elf[5] !== 1) throw new Error("not a 64-bit little-endian ELF file");
  const word = (at: number): number => Number(view.getBigUint64(at, true));
  const section = (index: number): { type: number; link: number; offset: number; size: number } => {
    const at = word(40) + index * view.getUint16(58, true);
    return { type: view.getUint32(at + 4, true), link: view.getUint32(at + 40, true), offset: word(at + 24), size: word(at + 32) };
  };
  const names: string[] = [];
  for (let i = 0; i < view.getUint16(60, true); i++) {
    const dynamic = section(i);
    if (dynamic.type !== 6 /* SHT_DYNAMIC */) continue;
    const strings = section(dynamic.link);
    for (let at = dynamic.offset; at < dynamic.offset + dynamic.size; at += 16) {
      if (word(at) !== 1 /* DT_NEEDED */) continue;
      const start = strings.offset + word(at + 8);
      names.push(new TextDecoder().decode(elf.subarray(start, elf.indexOf(0, start))));
    }
  }
  return names;
}

export interface ApkRequest {
  /** `<out>.bundle`: AndroidManifest.xml (bundleFiles) and, when the app uses abstract callbacks, the woven shims. */
  readonly bundleDir: string;
  /** The linked `libapp.so` (a `--entry library` build). */
  readonly lib: string;
  /** Paths of shared libraries that go beside it if it needs them. */
  readonly shared?: readonly string[];
  readonly abi: string;
  readonly out: string;
  /** Dev builds are debuggable (`run-as`, jdwp); release builds are not. */
  readonly debuggable: boolean;
  /** `owner#method(desc)V` shims (requires.abstractCallbacks). */
  readonly callbacks: readonly string[];
  /** The notices of third-party code, for `assets/licenses.txt`. */
  readonly licenses?: string | undefined;
}

/** What removes an output directory of an earlier build. */
export type ApkHost = DriverHost & { removeDir(path: string): void };

/** Each of these runs for seconds: as a tool of the build it ends with `lith` when a signal comes. */
async function must(host: DriverHost, what: string, command: string | readonly string[], args: readonly string[]): Promise<void> {
  const [cmd, ...pre] = typeof command === "string" ? [command] : command;
  const r = await host.runTool(cmd!, [...pre, ...args]);
  // Status -1: the program did not start, so none of the places a tool is looked for had it
  const looked = r.status < 0 ? "Searched ANDROID_BUILD_TOOLS, ANDROID_HOME/build-tools/<ANDROID_BUILD_TOOLS_VERSION, default 35.0.0> and PATH; D8 / AAPT2 / ZIPALIGN / APKSIGNER / JAVAC / KEYTOOL also name a tool directly.\n" : "";
  if (r.status !== 0) throw new Error(`${what} failed (${cmd}, exit code ${r.status}):\n${looked}${r.stderr ?? ""}${r.stdout ?? ""}`);
}

/** javac + d8 of the firmware: `<dir>/host.dex`. The firmware's sources come from the toolchain prefix (or LITH_ANDROID_FIRMWARE). */
export async function buildFirmwareDex(host: ApkHost, prefix: string | undefined, dir: string, firmwareSources: readonly string[]): Promise<string> {
  const compileJar = host.env("LITH_ANDROID_COMPILE_JAR") ??
    (host.env("ANDROID_HOME") ? host.join(host.env("ANDROID_HOME")!, "platforms", `android-${ANDROID_COMPILE_SDK}`, "android.jar") : undefined);
  if (!compileJar || !host.exists(compileJar)) throw new Error(`APK needs android.jar of android-${ANDROID_COMPILE_SDK} (ANDROID_HOME or LITH_ANDROID_COMPILE_JAR)`);
  if (firmwareSources.length === 0) throw new Error(`firmware sources not found (${prefix ?? "<prefix>"}/lib/lith/android/firmware or LITH_ANDROID_FIRMWARE)`);
  const classes = host.join(dir, "firmware-classes");
  // The jar takes the whole directory: a class of a source that is gone must not stay in it.
  host.removeDir(classes);
  host.mkdirp(classes);
  await must(host, "javac (firmware)", jdkTool(host, "javac"), ["--release", "8", "-proc:none", "-nowarn", "-classpath", compileJar, "-d", classes, ...firmwareSources]);
  // d8 reads a jar, so nested classes (Outer$Inner) need no listing
  const jar = host.join(dir, "firmware.jar");
  await must(host, "jar (firmware)", jdkTool(host, "jar"), ["cf", jar, "-C", classes, "."]);
  const out = host.join(dir, "host-dex");
  host.mkdirp(out);
  await must(host, "d8 (firmware)", sdkTool(host, "D8", "d8"), ["--min-api", String(ANDROID_API), "--lib", compileJar, "--output", out, jar]);
  return host.join(out, "classes.dex");
}

export async function buildApk(host: DriverHost, r: ApkRequest, firmwareDex: string): Promise<void> {
  const manifest = host.join(r.bundleDir, "AndroidManifest.xml");
  if (!host.exists(manifest)) throw new Error("APK needs the AndroidManifest.xml of --bundle-app: " + manifest);
  let dex = firmwareDex;
  if (r.callbacks.length) {
    const woven = host.join(r.bundleDir, "woven");
    await weaveCallbacks(host, woven, r.callbacks, firmwareDex);
    dex = host.join(woven, "classes.dex");
  }
  const compileJar = host.env("LITH_ANDROID_COMPILE_JAR") ?? host.join(host.env("ANDROID_HOME") ?? "", "platforms", `android-${ANDROID_COMPILE_SDK}`, "android.jar");
  const base = host.join(r.bundleDir, "base.apk");
  const aapt = sdkTool(host, "AAPT2", "aapt2");
  const config = host.join(r.bundleDir, MEDIA_CONFIG);
  const resources: string[] = [];
  if (host.exists(config)) {
    await must(host, "aapt2 compile", aapt, ["compile", "-o", r.bundleDir, config]);
    resources.push(host.join(r.bundleDir, "xml_cleartext_media.xml.flat"));
  }
  await must(host, "aapt2 link", aapt, ["link", "-o", base, "--manifest", manifest, "-I", compileJar,
    "--min-sdk-version", String(ANDROID_API), "--target-sdk-version", String(ANDROID_COMPILE_SDK), ...(r.debuggable ? ["--debug-mode"] : []), "--auto-add-overlay", ...resources]);
  const entries: { name: string; data: Uint8Array; deflate?: boolean }[] = readZip(host.readFile(base), base).filter(e => !e.name.endsWith("/")).map(e => ({ name: e.name, data: e.data }));
  const app = host.readFile(r.lib);
  entries.push({ name: "classes.dex", data: host.readFile(dex) }, { name: `lib/${r.abi}/libapp.so`, data: app });
  const needed = r.shared?.length ? neededLibraries(app) : [];
  for (const path of r.shared ?? []) {
    const file = path.replace(/^.*[/\\]/, "");
    if (needed.includes(file)) entries.push({ name: `lib/${r.abi}/${file}`, data: host.readFile(path) });
  }
  if (r.licenses) entries.push({ name: "assets/licenses.txt", data: new TextEncoder().encode(r.licenses), deflate: true });
  const unaligned = host.join(r.bundleDir, "unaligned.apk");
  host.writeFile(unaligned, writeStoredZip(entries));
  const aligned = host.join(r.bundleDir, "aligned.apk");
  await must(host, "zipalign", sdkTool(host, "ZIPALIGN", "zipalign"), ["-f", "-P", "16", "4", unaligned, aligned]);
  const keystore = await signingKeystore(host);
  await must(host, "apksigner", sdkTool(host, "APKSIGNER", "apksigner"), ["sign", "--ks", keystore, ...keyArgs(host), "--v4-signing-enabled", "false", "--out", r.out, aligned]);
}

/**
 * The passwords and the alias for apksigner. A password of the user's keystore stays in the environment (`env:`), never on a
 * command line; unset, it is the debug key's `android`, and the key's is the keystore's. apksigner takes the alias only as an
 * argument, and needs none for a keystore with one key.
 */
function keyArgs(host: DriverHost): string[] {
  const own = host.env("LITH_ANDROID_KEYSTORE") !== undefined;
  const from = (name: string): string | undefined => own && host.env(name) !== undefined ? "env:" + name : undefined;
  const store = from("LITH_ANDROID_KEYSTORE_PASSWORD") ?? "pass:android";
  const alias = own ? host.env("LITH_ANDROID_KEY_ALIAS") : "lithdebug";
  return ["--ks-pass", store, "--key-pass", from("LITH_ANDROID_KEY_PASSWORD") ?? store, ...(alias ? ["--ks-key-alias", alias] : [])];
}

/**
 * The keystore that signs: LITH_ANDROID_KEYSTORE, which must exist (a mistyped path must not sign with a new debug key), else the
 * local debug key `$HOME/.android/lith-debug.keystore` (`%USERPROFILE%` on Windows), generated with keytool on first use.
 */
export async function signingKeystore(host: DriverHost): Promise<string> {
  const explicit = host.env("LITH_ANDROID_KEYSTORE");
  if (explicit !== undefined) {
    if (host.exists(explicit)) return explicit;
    throw new Error("the keystore named by LITH_ANDROID_KEYSTORE does not exist: " + explicit);
  }
  const home = host.env("HOME") ?? host.env("USERPROFILE");
  if (!home) throw new Error("APK signing needs LITH_ANDROID_KEYSTORE or HOME (the debug key is generated on this machine and never committed)");
  const path = host.join(home, ".android", "lith-debug.keystore");
  if (host.exists(path)) return path;
  host.mkdirp(posixDirname(path));
  // Builds that start together each make a key of their own; the first one published is the one all of them sign with.
  const temp = host.cacheFs.temp(path);
  const keytool = host.env("KEYTOOL") ?? jdkTool(host, "keytool");
  await must(host, "keytool (generate debug key)", keytool, ["-genkeypair", "-keystore", temp, "-storepass", "android", "-keypass", "android", "-alias", "lithdebug",
    "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=Lith Debug,O=Lith,C=US"]);
  try { host.cacheFs.link(temp, path); }
  catch (e) { if (!host.exists(path)) throw e; }
  finally { host.cacheFs.remove(temp); }
  return path;
}

export interface ApkJob {
  /** The `-o` path; `<apk>.bundle/` holds the manifest, `libapp.so` and the intermediate files. */
  readonly apk: string;
  readonly lib: string;
  readonly shared?: readonly string[];
  readonly prefix: string | undefined;
  readonly firmware: AndroidFirmware;
  readonly rust: string;
  readonly release: boolean;
  readonly callbacks: readonly string[];
  /** The Java classes that the program's modules use (requires.jvmClasses). */
  readonly jvmClasses: readonly string[];
  readonly licenses?: string | undefined;
}

/** The tail of `lith build --apk` after the library link: firmware dex (its sources, listed by firmware.json) and buildApk. */
export async function packageApk(host: ApkHost & { assetDirectory(dir: string): string[] }, job: ApkJob): Promise<void> {
  const dir = job.apk + ".bundle";
  const left = job.firmware.optional.filter(c => !job.jvmClasses.includes(c)).map(c => c + ".java");
  const sources = job.firmware.sources.flatMap(d => host.assetDirectory(host.join(job.firmware.dir, d)).filter(f => f.endsWith(".java")).sort()
    .filter(f => !left.includes(d + "/" + f)).map(f => host.join(job.firmware.dir, d, f)));
  const dex = await buildFirmwareDex(host, job.prefix, dir, sources);
  await buildApk(host, { bundleDir: dir, lib: job.lib, ...(job.shared ? { shared: job.shared } : {}), abi: ANDROID_ABI[job.rust]!, out: job.apk, debuggable: !job.release, callbacks: job.callbacks, licenses: job.licenses }, dex);
}

export async function finishApkBuild(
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
): Promise<void> {
  await packageApk(host, {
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

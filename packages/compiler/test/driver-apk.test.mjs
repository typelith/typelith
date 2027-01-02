// APK assembly (driver/packaging/apk.ts) — the stored zip writer against node's zlib / our own zip reader, the manifest of an
// Android bundle, and the exact SDK tool sequence (aapt2 link → zip → zipalign → apksigner) against a recording host. The real
// tools run in packages/device/test/android.test.mjs on an emulator.
import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { writeAppBundle } from "../src/driver/commands/mobile.ts";
import { buildApk, buildFirmwareDex, finishApkBuild, neededLibraries, signingKeystore, weaveBundle, writeStoredZip } from "../src/driver/packaging/apk.ts";
import { callbackClass } from "../../std/src/lith/jni-class.ts";
import { readZip, parseClass } from "../src/bindgen/jvm/jvm-class.ts";
import { JvmFormatError } from "../src/util/jvm-signature.ts";
import { parseAppConfig } from "../src/driver/project/lith-config.ts";
import { androidFirmware, bundleFiles } from "../src/driver/packaging/mobile.ts";
import { parseArgs } from "../src/driver/cli.ts";

test("the stored zip round-trips through the repo's zip reader", () => {
  const data = new TextEncoder().encode("hello android\n".repeat(50));
  const entries = [{ name: "AndroidManifest.xml", data: new Uint8Array([1, 2, 3]) }, { name: "lib/x86_64/libapp.so", data }, { name: "classes.dex", data: new Uint8Array(0) }];
  const zip = writeStoredZip(entries);
  assert.deepEqual(readZip(zip).map(e => [e.name, [...e.data]]), entries.map(e => [e.name, [...e.data]]));
  assert.deepEqual(writeStoredZip(entries), zip, "deterministic: identical inputs give identical bytes");
  assert.throws(() => writeStoredZip([{ name: "../x", data }]), /invalid zip entry/);
  assert.throws(() => writeStoredZip([{ name: "/abs", data }]), /invalid zip entry/);
});

test("a packed entry is smaller, and any zip reader gets its text back", () => {
  const data = new TextEncoder().encode("Permission is hereby granted\n".repeat(200));
  const stored = writeStoredZip([{ name: "assets/licenses.txt", data }]), packed = writeStoredZip([{ name: "assets/licenses.txt", data, deflate: true }, { name: "after", data }]);
  assert.ok(packed.length - data.length < stored.length / 4, "packed");
  assert.deepEqual(readZip(packed).map(e => [e.name, Buffer.from(e.data).equals(data)]), [["assets/licenses.txt", true], ["after", true]]);
  // The local header, which Android reads without the directory: method 8, both sizes, and a raw stream that zlib takes
  const at = new DataView(packed.buffer), from = 30 + "assets/licenses.txt".length;
  assert.deepEqual([at.getUint16(8, true), at.getUint32(22, true)], [8, data.length]);
  assert.ok(inflateRawSync(packed.subarray(from, from + at.getUint32(18, true))).equals(data));
});

test("readZip rejects a bad CRC, a central directory past the end and an entry that runs past it", () => {
  const data = new TextEncoder().encode("payload ".repeat(8));
  const zip = writeStoredZip([{ name: "a.txt", data }]);
  const bad = (bytes, re) => assert.throws(() => readZip(bytes, "t.zip"), e => e instanceof JvmFormatError && re.test(e.message), String(re));
  const flipped = zip.slice();
  flipped[30 + 5] ^= 1; // first data byte (local header 30 + "a.txt")
  bad(flipped, /t\.zip: a\.txt: CRC/);
  const end = zip.length - 22, cd = end - (46 + 5);
  const longName = zip.slice();
  new DataView(longName.buffer).setUint16(cd + 28, 0xfff0, true);
  bad(longName, /bad central directory entry 0/);
  const pastEnd = zip.slice();
  new DataView(pastEnd.buffer).setUint32(end + 12, 0x7fffffff, true);
  bad(pastEnd, /central directory/);
  bad(new Uint8Array([0x50, 0x4b, 5, 6]), /not a zip archive/);
});

const app = parseAppConfig("lapis.app.json", JSON.stringify({ id: "dev.example.app", name: "Example" }));

const FIRMWARE = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../crates/lapis-host/android/firmware.json"), "utf8"));
const firmware = { dir: "/fw", application: FIRMWARE.application, components: FIRMWARE.components, sources: FIRMWARE.sources, receiver: FIRMWARE.receiver };

test("an Android bundle manifest takes the Application and the host Activity from the firmware descriptor, minSdk 29", () => {
  const xml = bundleFiles(app, "android", new Map(), firmware).get("AndroidManifest.xml");
  assert.match(xml, /package="dev\.example\.app"/);
  assert.match(xml, /<uses-sdk android:minSdkVersion="29"\/>/);
  assert.match(xml, /<application android:name="lith\.lapis\.LapisApplication" android:label="Example" android:allowNativeHeapPointerTagging="false">/);
  assert.match(xml, /<activity android:name="lith\.lapis\.LapisActivity" android:exported="true" android:label="Example"/);
  assert.match(xml, /lith\.lapis\.lib_name" android:value="app"/);
  assert.match(xml, /android\.intent\.action\.MAIN/);
  assert.match(xml, /android\.intent\.category\.LAUNCHER/);
  const escaped = bundleFiles(parseAppConfig("x", JSON.stringify({ id: "dev.example.app", name: 'A "B" <&>' })), "android", new Map(), firmware).get("AndroidManifest.xml");
  assert.match(escaped, /android:label="A &quot;B&quot; &lt;&amp;&gt;"/);
  const bare = bundleFiles(app, "android", new Map()).get("AndroidManifest.xml");
  assert.doesNotMatch(bare, /android:name="lith\./, "without a firmware descriptor (a plain --bundle-app) the driver declares no Application or Activity of its own");
});

test("the firmware descriptor is read and validated only for an APK build", () => {
  const file = "/pfx/lib/lith/android/firmware/firmware.json";
  const host = (text) => ({ join: (...p) => p.join("/"), env: () => undefined, exists: f => f === file, readFile: () => new TextEncoder().encode(text) });
  assert.equal(androidFirmware(host("{"), "/pfx", false), undefined, "not an APK build: never read");
  const ok = androidFirmware(host(JSON.stringify(FIRMWARE)), "/pfx", true);
  assert.equal(ok.dir, "/pfx/lib/lith/android/firmware");
  assert.deepEqual(ok.sources, ["lith/lapis"]);
  assert.deepEqual(ok.optional, ["lith/lapis/LapisBroadcast", "lith/lapis/LapisCamera", "lith/lapis/LapisFrames", "lith/lapis/LapisJobService", "lith/lapis/LapisScanner", "lith/lapis/LapisVideo"]);
  assert.throws(() => androidFirmware({ ...host(""), exists: () => false }, "/pfx", true), /firmware\.json/);
  for (const bad of [{}, { ...FIRMWARE, backgroundRunner: 1 }, { ...FIRMWARE, receiver: "a b" }, { ...FIRMWARE, application: "a b" }, { ...FIRMWARE, components: [] }, { ...FIRMWARE, sources: ["../x"] }, { ...FIRMWARE, sources: ["/abs"] }, { ...FIRMWARE, optional: "x" }]) {
    assert.throws(() => androidFirmware(host(JSON.stringify(bad)), "/pfx", true), /expected \{ application/);
  }
});

function recorder(files = {}) {
  const calls = [];
  const written = new Map();
  const env = { ANDROID_HOME: "/sdk", HOME: "/home/u", JAVAC: "/jdk/bin/javac" };
  return {
    calls, written,
    host: {
      platform: "linux", arch: "x64", join: (...p) => p.join("/"), env: k => env[k],
      exists: path => path in files || written.has(path) || /^\/sdk\/platforms\/android-(29|35)\/android\.jar$/.test(path) || path === "/home/u/.android/lith-debug.keystore",
      readFile: path => files[path] ?? written.get(path) ?? new Uint8Array([0]),
      writeFile: (path, data) => written.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data),
      mkdirp() {},
      cacheFs: { temp: path => path + ".tmp", link: (from, to) => written.set(to, written.get(from)), remove: path => written.delete(path) },
      removeDir: path => calls.push(["removeDir", path]),
      runTool(cmd, args) {
        calls.push([cmd, ...args]);
        if (cmd === "aapt2") written.set(args[args.indexOf("-o") + 1], writeStoredZip([{ name: "AndroidManifest.xml", data: new Uint8Array([9, 9]) }]));
        return { status: 0, stdout: "", stderr: "" };
      },
    },
  };
}

test("aapt2 compiles the media resource and removing the declaration restores the original APK inputs and bytes", async () => {
  const { host, calls, written } = recorder();
  const config = "res/xml/cleartext_media.xml";
  const resource = new Uint8Array([3, 4, 5]);
  const dirs = new Set();
  host.mkdirp = d => dirs.add(d);
  host.removeDir = file => written.delete(file);
  host.runTool = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args[0] === "link") written.set("o.bundle/base.apk", writeStoredZip([
      { name: "AndroidManifest.xml", data: written.get("o.bundle/AndroidManifest.xml") },
      ...(args.includes("o.bundle/xml_cleartext_media.xml.flat") ? [{ name: config, data: resource }] : []),
    ]));
    return { status: 0 };
  };
  async function pack(app) {
    calls.length = 0;
    await writeAppBundle(host, app, "android", new Map(), undefined, "o", undefined, false, weaveBundle);
    await buildApk(host, { bundleDir: "o.bundle", lib: "l", abi: "x86_64", out: "o", debuggable: true, callbacks: [] }, "fw.dex");
    return written.get("o.bundle/unaligned.apk");
  }
  const original = await pack(app);
  const originalCalls = [...calls];
  const withMedia = await pack({ ...app, cleartextMedia: ["nas.local"] });
  assert.ok(dirs.has("o.bundle/res/xml"));
  assert.deepEqual(calls[0], ["aapt2", "compile", "-o", "o.bundle", "o.bundle/" + config]);
  assert.equal(calls[1].at(-1), "o.bundle/xml_cleartext_media.xml.flat");
  assert.deepEqual(readZip(withMedia).find(e => e.name === config).data, resource);
  const xml = () => new TextDecoder().decode(written.get("o.bundle/" + config));
  assert.match(xml(), /<base-config cleartextTrafficPermitted="false"\/>\n<domain-config/);
  const network = readZip(await pack({ ...app, cleartextMedia: ["nas.local", "192.168.0.0/16"] }));
  assert.deepEqual(network.find(e => e.name === config).data, resource);
  assert.match(new TextDecoder().decode(network.find(e => e.name === "AndroidManifest.xml").data), /android:value="hosts:nas.local,192\.168\.0\.0\/16"/);
  assert.match(xml(), /<base-config cleartextTrafficPermitted="true"\/>/);
  assert.doesNotMatch(xml(), /domain-config/);
  assert.deepEqual(await pack({ ...app, cleartextMedia: ["nas.local"] }), withMedia);
  assert.match(xml(), /<base-config cleartextTrafficPermitted="false"\/>\n<domain-config/);
  assert.deepEqual(await pack(app), original);
  assert.deepEqual(calls, originalCalls);
});

test("buildApk runs aapt2, packs dex and the library, zipaligns for 16 KiB pages and signs", async () => {
  const { host, calls, written } = recorder({ "b/AndroidManifest.xml": new Uint8Array([1]), "b/libapp.so": new Uint8Array([7, 7, 7]), "fw.dex": new Uint8Array([5]) });
  await buildApk(host, { bundleDir: "b", lib: "b/libapp.so", abi: "x86_64", out: "out.apk", debuggable: true, callbacks: [] }, "fw.dex");
  assert.deepEqual(calls.map(c => c[0]), ["aapt2", "zipalign", "apksigner"]);
  const [aapt2, zipalign, signer] = calls;
  assert.deepEqual(aapt2.slice(0, 5), ["aapt2", "link", "-o", "b/base.apk", "--manifest"]);
  assert.ok(aapt2.includes("--debug-mode") && aapt2.includes("--min-sdk-version") && aapt2.includes("29"));
  assert.deepEqual(zipalign, ["zipalign", "-f", "-P", "16", "4", "b/unaligned.apk", "b/aligned.apk"]);
  assert.deepEqual(signer.slice(0, 5), ["apksigner", "sign", "--ks", "/home/u/.android/lith-debug.keystore", "--ks-pass"]);
  assert.equal(signer.at(-1), "b/aligned.apk");
  assert.ok(signer.includes("--v4-signing-enabled"));
  const zip = readZip(written.get("b/unaligned.apk"));
  assert.deepEqual(zip.map(e => e.name), ["AndroidManifest.xml", "classes.dex", "lib/x86_64/libapp.so"]);
  assert.deepEqual([...zip[1].data], [5]);
  await buildApk(host, { bundleDir: "b", lib: "b/libapp.so", abi: "x86_64", out: "out.apk", debuggable: true, callbacks: [], licenses: "==== a 1\n" }, "fw.dex");
  assert.equal(new TextDecoder().decode(readZip(written.get("b/unaligned.apk")).find(e => e.name === "assets/licenses.txt").data), "==== a 1\n");
  const release = recorder({ "b/AndroidManifest.xml": new Uint8Array([1]) });
  await buildApk(release.host, { bundleDir: "b", lib: "b/libapp.so", abi: "arm64-v8a", out: "o.apk", debuggable: false, callbacks: [] }, "fw.dex");
  assert.ok(!release.calls[0].includes("--debug-mode"), "release builds are not debuggable");
  assert.ok(readZip(release.written.get("b/unaligned.apk")).some(e => e.name === "lib/arm64-v8a/libapp.so"));
});

/** An ELF library with nothing but the names of the libraries it needs. */
function elf(names) {
  const strings = Buffer.from("\0" + names.map(name => name + "\0").join(""));
  const dynamic = Buffer.alloc(16 * (names.length + 1)); // ends with DT_NULL
  names.forEach((name, i) => { dynamic.writeBigUInt64LE(1n, i * 16); dynamic.writeBigUInt64LE(BigInt(strings.indexOf(name + "\0")), i * 16 + 8); });
  const header = Buffer.alloc(64), sections = Buffer.alloc(3 * 64);
  header.set([0x7f, 0x45, 0x4c, 0x46, 2, 1]);
  header.writeBigUInt64LE(BigInt(64 + strings.length + dynamic.length), 40);
  header.writeUInt16LE(64, 58);
  header.writeUInt16LE(3, 60);
  const section = (i, type, link, offset, size) => {
    sections.writeUInt32LE(type, i * 64 + 4); sections.writeUInt32LE(link, i * 64 + 40);
    sections.writeBigUInt64LE(BigInt(offset), i * 64 + 24); sections.writeBigUInt64LE(BigInt(size), i * 64 + 32);
  };
  section(1, 3, 0, 64, strings.length);
  section(2, 6, 1, 64 + strings.length, dynamic.length);
  return new Uint8Array(Buffer.concat([header, strings, dynamic, sections]));
}

test("a shared library beside the archive goes into the APK if the program needs it", async () => {
  assert.deepEqual(neededLibraries(elf(["libc.so", "libextra.so"])), ["libc.so", "libextra.so"]);
  assert.throws(() => neededLibraries(new Uint8Array(100)), /ELF/);
  for (const [needs, there] of [[["libc.so", "libextra.so"], true], [["libc.so"], false]]) {
    const { host, written } = recorder({ "b/AndroidManifest.xml": new Uint8Array([1]), "b/libapp.so": elf(needs), "a/libextra.so": new Uint8Array([8]) });
    await buildApk(host, { bundleDir: "b", lib: "b/libapp.so", shared: ["a/libextra.so"], abi: "arm64-v8a", out: "o.apk", debuggable: false, callbacks: [] }, "fw.dex");
    assert.deepEqual(readZip(written.get("b/unaligned.apk")).filter(e => e.name.startsWith("lib/")).map(e => e.name),
      ["lib/arm64-v8a/libapp.so", ...(there ? ["lib/arm64-v8a/libextra.so"] : [])]);
  }
});

test("an APK carries an optional firmware class only when a module of the program requires it", async () => {
  const sources = async (jvmClasses, referenced = []) => {
    const { host, calls } = recorder({ "o.apk.bundle/AndroidManifest.xml": new Uint8Array([1]), "/pfx/lib/lith/android/firmware/firmware.json": new TextEncoder().encode(JSON.stringify(FIRMWARE)) });
    await finishApkBuild({ ...host, assetDirectory: () => ["LapisBroadcast.java", "LapisScanner.java", "LapisCamera.java", "LapisJobService.java", "LapisActivity.java", "LapisVideo.java", "LapisFrames.java"], stderr() {} },
      "o.apk", "l.so", "/pfx", "aarch64-linux-android", false, new Map([["jvmClasses", jvmClasses]]), undefined, [], undefined, { classes: new Map(), jars: [], receivers: [], referenced, resources: undefined });
    return calls.find(c => c[0].endsWith("javac")).filter(a => a.endsWith(".java")).map(f => f.slice(f.lastIndexOf("/") + 1));
  };
  assert.deepEqual(await sources([]), ["LapisActivity.java"]);
  assert.deepEqual(await sources(["lith/lapis/LapisBroadcast"]), ["LapisActivity.java", "LapisBroadcast.java"]);
  assert.deepEqual(await sources(["lith/lapis/LapisVideo", "lith/lapis/LapisFrames"]), ["LapisActivity.java", "LapisFrames.java", "LapisVideo.java"]);
  assert.deepEqual(await sources(["lith/lapis/LapisJobService"]), ["LapisActivity.java", "LapisJobService.java"]);
  assert.deepEqual(await sources([], ["lith/lapis/LapisJobService"]), ["LapisActivity.java", "LapisJobService.java"]);
  assert.deepEqual(await sources(["lith/lapis/LapisCamera", "lith/lapis/LapisHost", "lith/lapis/LapisFrames"]), ["LapisActivity.java", "LapisCamera.java", "LapisFrames.java"]);
  assert.deepEqual(await sources(["lith/lapis/LapisScanner", "lith/lapis/LapisCamera", "lith/lapis/LapisFrames"]), ["LapisActivity.java", "LapisCamera.java", "LapisFrames.java", "LapisScanner.java"]);
});

test("receivers, Java libraries and resources of the application", async () => {
  const text = android => JSON.stringify({ id: "dev.example.app", name: "Example", android });
  const config = parseAppConfig("/app/lapis.app.json", text({ jars: ["libs/a.jar", "/abs/b.jar"], resources: "res",
    receivers: [{ entry: "clock", actions: ["android.appwidget.action.APPWIDGET_UPDATE"], metadata: { "android.appwidget.provider": "@xml/clock", plain: "a \"b\"" } }, { entry: "boot", exported: true, permission: "a.b.C" }] }));
  assert.deepEqual([config.android.jars, config.android.resources], [["/app/libs/a.jar", "/abs/b.jar"], "/app/res"]);
  const xml = bundleFiles(config, "android", new Map(), firmware).get("AndroidManifest.xml");
  assert.ok(xml.includes('<receiver android:name="lith.receivers.clock" android:process=":clock" android:exported="false"><intent-filter><action android:name="android.appwidget.action.APPWIDGET_UPDATE"/></intent-filter>' +
    '<meta-data android:name="android.appwidget.provider" android:resource="@xml/clock"/><meta-data android:name="plain" android:value="a &quot;b&quot;"/></receiver>'), xml);
  assert.ok(xml.includes('<receiver android:name="lith.receivers.boot" android:process=":boot" android:exported="true" android:permission="a.b.C"></receiver>'), xml);
  for (const bad of [{ receivers: {} }, { receivers: [{ entry: "main" }] }, { receivers: [{ entry: "a-b" }] }, { receivers: [{ entry: "a" }, { entry: "a" }] }, { receivers: [{ entry: "a", action: [] }] },
    { receivers: [{ entry: "a", actions: ["x y"] }] }, { receivers: [{ entry: "a", metadata: { k: 1 } }] }, { jars: "a.jar" }, { resources: 1 }]) assert.throws(() => parseAppConfig("app", text(bad)), /android/, JSON.stringify(bad));

  const files = { "o.apk.bundle/AndroidManifest.xml": new Uint8Array([1]), "/pfx/lib/lith/android/firmware/firmware.json": new TextEncoder().encode(JSON.stringify(FIRMWARE)) };
  const build = async there => {
    const { host, calls, written } = recorder({ ...files, ...Object.fromEntries(there.map(f => [f, new Uint8Array([1])])) });
    await finishApkBuild({ ...host, assetDirectory: () => ["LapisActivity.java", "LapisBroadcast.java"], stderr() {} }, "o.apk", "l.so", "/pfx", "aarch64-linux-android", false, new Map(), undefined, [], undefined,
      { classes: new Map([["lith.ffi.Made_1", new Uint8Array([7])]]), jars: config.android.jars, resources: config.android.resources, receivers: ["clock"] });
    return { calls, written };
  };
  const { calls, written } = await build(["/app/libs/a.jar", "/abs/b.jar", "/app/res"]), call = name => calls.find(c => c[0].endsWith(name));
  assert.ok(call("javac").some(a => a.endsWith("LapisBroadcast.java")));
  assert.deepEqual(call("d8").slice(-3), ["o.apk.bundle/firmware.jar", "/app/libs/a.jar", "/abs/b.jar"]);
  assert.deepEqual(written.get("o.apk.bundle/firmware-classes/lith/ffi/Made_1.class"), new Uint8Array([7]));
  const receiver = parseClass(written.get("o.apk.bundle/firmware-classes/lith/receivers/clock.class"));
  assert.deepEqual([receiver.name, receiver.superName, receiver.methods.map(m => m.name + m.desc)], ["lith/receivers/clock", "lith/lapis/LapisBroadcast", ["<init>()V"]]);
  assert.deepEqual(calls.filter(c => c[0].endsWith("aapt2")).map(c => c[1]), ["compile", "link"]);
  await assert.rejects(build(["/app/res"]), /there is no \/app\/libs\/a\.jar/);
  await assert.rejects(build(["/app/libs/a.jar", "/abs/b.jar"]), /there is no \/app\/res/);
});

test("a release APK signed with the debug key says so; a debug APK and an explicit keystore do not", async () => {
  const warned = async (release, keystore) => {
    const { host } = recorder({ "o.apk.bundle/AndroidManifest.xml": new Uint8Array([1]), "/pfx/lib/lith/android/firmware/firmware.json": new TextEncoder().encode(JSON.stringify(FIRMWARE)), ks: new Uint8Array([1]) });
    let text = "";
    await finishApkBuild({ ...host, env: k => k === "LITH_ANDROID_KEYSTORE" ? keystore : host.env(k), assetDirectory: () => ["A.java"], stderr: t => { text += t; } },
      "o.apk", "l.so", "/pfx", "aarch64-linux-android", release, new Map());
    return text;
  };
  assert.match(await warned(true), /debug key/);
  assert.equal(await warned(false), "");
  assert.equal(await warned(true, "ks"), "");
});

test("--apk with abstract callbacks finds android.jar and d8 in ANDROID_HOME", async () => {
  const d8 = "/sdk/build-tools/35.0.0/d8";
  const { host, calls } = recorder({ "b/AndroidManifest.xml": new Uint8Array([1]), "b/woven/classes.dex": new Uint8Array([6]), [d8]: new Uint8Array([1]) });
  await buildApk(host, { bundleDir: "b", lib: "b/libapp.so", abi: "x86_64", out: "out.apk", debuggable: true,
    callbacks: ["android/net/ConnectivityManager$NetworkCallback#onLost(Landroid/net/Network;)V"] }, "fw.dex");
  const [javac, dex] = calls;
  assert.deepEqual([javac[0], dex[0]], ["/jdk/bin/javac", d8]);
  assert.equal(javac[javac.indexOf("-classpath") + 1], "/sdk/platforms/android-29/android.jar");
  assert.equal(dex[dex.indexOf("--lib") + 1], "/sdk/platforms/android-29/android.jar");
  assert.ok(dex.includes("fw.dex"));
});

test("on Windows the SDK tools are found as .exe and the .bat wrappers (d8, apksigner) run their jars", async () => {
  const bt = "C:/sdk/build-tools/35.0.0";
  const env = { ANDROID_HOME: "C:/sdk", HOME: "C:/u", JAVAC: "C:/jdk/bin/javac.exe" };
  const present = new Set([`${bt}/aapt2.exe`, `${bt}/zipalign.exe`, `${bt}/lib/apksigner.jar`, `${bt}/lib/d8.jar`, "C:/sdk/platforms/android-35/android.jar", "C:/u/.android/lith-debug.keystore", "b/AndroidManifest.xml"]);
  const calls = [], written = new Map();
  const host = {
    platform: "win32", arch: "x64", join: (...p) => p.join("/"), env: k => env[k], mkdirp() {}, removeDir() {},
    exists: path => present.has(path) || written.has(path),
    readFile: path => written.get(path) ?? new Uint8Array([0]),
    writeFile: (path, data) => written.set(path, data),
    runTool(cmd, args) {
      calls.push([cmd, ...args]);
      if (cmd.endsWith("aapt2.exe")) written.set(args[args.indexOf("-o") + 1], writeStoredZip([{ name: "AndroidManifest.xml", data: new Uint8Array([9]) }]));
      return { status: 0, stdout: "", stderr: "" };
    },
  };
  await buildApk(host, { bundleDir: "b", lib: "b/libapp.so", abi: "x86_64", out: "out.apk", debuggable: true, callbacks: [] }, "fw.dex");
  assert.deepEqual(calls.map(c => c[0]), [`${bt}/aapt2.exe`, `${bt}/zipalign.exe`, "C:/jdk/bin/java.exe"]);
  assert.deepEqual(calls[2].slice(1, 4), ["-jar", `${bt}/lib/apksigner.jar`, "sign"]);
  calls.length = 0;
  await buildFirmwareDex(host, "C:/pfx", "w", ["A.java"]);
  assert.deepEqual(calls.map(c => c.slice(0, 4)), [
    ["C:/jdk/bin/javac.exe", "--release", "8", "-proc:none"],
    ["C:/jdk/bin/jar.exe", "cf", "w/firmware.jar", "-C"],
    ["C:/jdk/bin/java.exe", "-cp", `${bt}/lib/d8.jar`, "com.android.tools.r8.D8"],
  ]);
});

test("a failing SDK tool fails the build naming the tool and its output", async () => {
  const { host } = recorder({ "b/AndroidManifest.xml": new Uint8Array([1]) });
  const failing = { ...host, runTool: (cmd, args) => cmd === "zipalign" ? { status: 1, stdout: "", stderr: "bad alignment" } : host.runTool(cmd, args) };
  await assert.rejects(() => buildApk(failing, { bundleDir: "b", lib: "l", abi: "x86_64", out: "o", debuggable: true, callbacks: [] }, "d"), /zipalign failed.*bad alignment/s);
  await assert.rejects(() => buildApk(host, { bundleDir: "missing", lib: "l", abi: "x86_64", out: "o", debuggable: true, callbacks: [] }, "d"), /AndroidManifest/);
});

test("the firmware is compiled against android-35 and dexed from a jar; the debug key is generated once, locally", async () => {
  const { host, calls, written } = recorder();
  const dex = await buildFirmwareDex(host, undefined, "w", ["fw/A.java", "fw/B.java"]);
  assert.equal(dex, "w/host-dex/classes.dex");
  // the classes of an earlier build go first: jar packs the whole directory
  assert.deepEqual(calls.shift(), ["removeDir", "w/firmware-classes"]);
  assert.deepEqual(calls.map(c => c[0]), ["/jdk/bin/javac", "/jdk/bin/jar", "d8"]);
  assert.ok(calls[0].includes("/sdk/platforms/android-35/android.jar") && calls[0].includes("fw/A.java"));
  assert.deepEqual(written.get("w/firmware-classes/lith/ffi/Callback.class"), callbackClass(), "the class of `jni` of lith:ffi is among them, and current (node tools/gen.mjs --only jni-class)");
  await assert.rejects(() => buildFirmwareDex(host, undefined, "w", []), /firmware sources/);
  const fresh = recorder();
  fresh.host.exists = () => false;
  const key = "/home/u/.android/lith-debug.keystore";
  assert.equal(await signingKeystore(fresh.host), key);
  assert.equal(fresh.calls[0][0], "/jdk/bin/keytool");
  // made beside the key and then published, so that a second build sees a whole keystore or none
  assert.deepEqual(fresh.calls[0].slice(1, 4), ["-genkeypair", "-keystore", key + ".tmp"]);
  // only the directory of the file is made, and on Windows the home is USERPROFILE
  const { env } = fresh.host, made = [];
  fresh.host.mkdirp = path => made.push(path);
  for (const home of ["/home/v", "C:\\Users\\u"]) {
    fresh.host.env = name => name === "HOME" ? undefined : name === "USERPROFILE" ? home : env(name);
    assert.equal(await signingKeystore(fresh.host), home + "/.android/lith-debug.keystore");
  }
  assert.deepEqual(made, ["/home/v/.android", "C:/Users/u/.android"]);
});

test("the user's keystore must exist, and its passwords stay out of the command line", async () => {
  const signer = async (vars, files = { "b/AndroidManifest.xml": new Uint8Array([1]), "my.jks": new Uint8Array([1]) }) => {
    const { host, calls } = recorder(files);
    const { env } = host;
    host.env = name => vars[name] ?? env(name);
    await buildApk(host, { bundleDir: "b", lib: "l", abi: "x86_64", out: "o", debuggable: false, callbacks: [] }, "fw.dex");
    assert.ok(!calls.some(c => c[0].endsWith("keytool")), "no key is made");
    const args = calls.at(-1);
    return args.slice(args.indexOf("--ks"), args.indexOf("--v4-signing-enabled"));
  };
  await assert.rejects(() => signer({ LITH_ANDROID_KEYSTORE: "release.jsk" }), /release\.jsk/);
  const secrets = { LITH_ANDROID_KEYSTORE: "my.jks", LITH_ANDROID_KEYSTORE_PASSWORD: "s3cret-store", LITH_ANDROID_KEY_ALIAS: "upload", LITH_ANDROID_KEY_PASSWORD: "s3cret-key" };
  assert.deepEqual(await signer(secrets), ["--ks", "my.jks", "--ks-pass", "env:LITH_ANDROID_KEYSTORE_PASSWORD", "--key-pass", "env:LITH_ANDROID_KEY_PASSWORD", "--ks-key-alias", "upload"]);
  // one password and no alias: a keystore with one key
  assert.deepEqual(await signer({ LITH_ANDROID_KEYSTORE: "my.jks", LITH_ANDROID_KEYSTORE_PASSWORD: "s3cret-store" }),
    ["--ks", "my.jks", "--ks-pass", "env:LITH_ANDROID_KEYSTORE_PASSWORD", "--key-pass", "env:LITH_ANDROID_KEYSTORE_PASSWORD"]);
  // without a keystore of one's own the variables are not the debug key's
  const { LITH_ANDROID_KEYSTORE: _, ...stray } = secrets;
  assert.deepEqual(await signer(stray, { "b/AndroidManifest.xml": new Uint8Array([1]) }),
    ["--ks", "/home/u/.android/lith-debug.keystore", "--ks-pass", "pass:android", "--key-pass", "pass:android", "--ks-key-alias", "lithdebug"]);
});

test("--apk is only for building an Android target from source", async () => {
  const { runCli } = await import("../src/driver/cli.ts");
  const out = [];
  const h = { stdout: t => out.push(t), stderr: t => out.push(t), platform: "linux", arch: "x64", env: () => undefined };
  assert.equal(parseArgs(["build", "m.ts", "--apk", "--target", "x86_64-linux-android", "-o", "a.apk"]).flags.has("--apk"), true);
  for (const argv of [["build", "m.ts", "--apk", "-o", "a.apk"], ["build", "m.ts", "--apk", "--target", "aarch64-apple-ios", "-o", "a.apk"],
    ["build", "m.ts", "--apk", "--target", "x86_64-linux-android"], ["build", "m.ts", "--apk", "--target", "x86_64-linux-android", "--entry", "binary", "-o", "a"],
    ["check", "m.ts", "--apk", "--target", "x86_64-linux-android"]]) {
    out.length = 0;
    assert.notEqual(await runCli(h, argv), 0, argv.join(" "));
    assert.match(out.join(""), /--apk/);
  }
});

test("a reused bundle directory keeps nothing an earlier build generated", async () => {
  const { host, written } = recorder();
  const removed = [];
  host.removeDir = path => removed.push(path);
  written.set("o.bundle/classes.dex", new Uint8Array(1));
  await writeAppBundle(host, app, "android", new Map(), undefined, "o", undefined, false, weaveBundle);
  assert.deepEqual(removed, ["o.bundle/classes.dex"]);
});

test("a build without --apk weaves its callbacks into the dex of the firmware too", async () => {
  const { host, calls } = recorder({ "/pfx/lib/lith/android/firmware/firmware.json": new TextEncoder().encode(JSON.stringify(FIRMWARE)), "o.bundle/classes.dex": new Uint8Array([6]) });
  host.assetDirectory = () => ["LapisActivity.java"];
  const callbacks = ["android/net/ConnectivityManager$NetworkCallback#onLost(Landroid/net/Network;)V"];
  await writeAppBundle(host, app, "android", new Map([["abstractCallbacks", callbacks]]), "/pfx", "o", undefined, false, weaveBundle);
  const [firmware, woven] = calls.filter(c => c[0] === "d8");
  assert.equal(firmware[firmware.indexOf("--output") + 1], "o.bundle/host-dex");
  assert.ok(woven.includes("o.bundle/host-dex/classes.dex") && woven[woven.indexOf("--output") + 1] === "o.bundle");
});

test("a tool that did not start says where it was looked for", async () => {
  const { host } = recorder({ "b/AndroidManifest.xml": new Uint8Array([1]) });
  const missing = { ...host, runTool: () => ({ status: -1, stdout: "", stderr: "ENOENT" }) };
  await assert.rejects(() => buildApk(missing, { bundleDir: "b", lib: "l", abi: "x86_64", out: "o", debuggable: true, callbacks: [] }, "d"), /ANDROID_HOME\/build-tools/);
});

test("a signal to the driver ends a tool of the SDK that is running", { skip: process.platform === "win32" }, async t => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "lith-apk-signal-"));
  const file = name => join(dir.path, name), url = path => JSON.stringify(new URL(path, import.meta.url).href);
  writeFileSync(file("javac"), `#!/bin/sh\necho $$ > "${file("pid.new")}"\nmv "${file("pid.new")}" "${file("pid")}"\nexec sleep 60\n`, { mode: 0o755 });
  const sdk = join(dir.path, "platforms/android-35");
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(sdk, "android.jar"), "");
  writeFileSync(file("run.mjs"), `import ${url("../../host-node/src/ts-loader.mjs")};
    const { createNodeCliHost } = await import(${url("../../host-node/src/cli-host.mjs")}), { buildFirmwareDex } = await import(${url("../src/driver/packaging/apk.ts")});
    await buildFirmwareDex(createNodeCliHost(process.env), undefined, ${JSON.stringify(dir.path)}, ["A.java"]);`);
  const child = spawn(process.execPath, ["--no-warnings", file("run.mjs")], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, JAVAC: file("javac"), ANDROID_HOME: dir.path } });
  let err = "";
  child.stderr.setEncoding("utf8").on("data", text => { err += text; });
  t.after(() => child.kill("SIGKILL"));
  while (!existsSync(file("pid"))) { assert.equal(child.exitCode, null, err); await new Promise(resolve => setTimeout(resolve, 20)); }
  child.kill("SIGTERM");
  const [status] = await once(child, "close");
  assert.equal(status, 143, err);
  assert.throws(() => process.kill(Number(readFileSync(file("pid"), "utf8")), 0), { code: "ESRCH" });
});

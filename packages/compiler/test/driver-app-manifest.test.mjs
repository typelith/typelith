import { nativeAppModules } from "../../lapis-capability-types/test/support/native-modules.mjs";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { compileSource } from "./support/front-end.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { parseAppConfig } from "../src/driver/project/lith-config.ts";
import { bundleFiles, callbackSources, weaveCallbacks } from "../src/driver/packaging/mobile.ts";
import { nativeRequirements } from "../src/driver/project/app-modules.ts";
import { extendedClasses } from "../src/driver/packaging/java-classes.ts";

const apps = nativeAppModules();
const android = file => compileSource(new URL(file, import.meta.url), { targetOs: "android", stdClosure: true }, {}, undefined, ["esnext", "lith.web", "lith"], apps);
async function androidNeeds(file) {
  const fe = await android(file);
  return nativeRequirements(createNodeCliHost(process.env), fe.moduleFiles, fe.executedModules, "android", new Set());
}

const task = { id: "example.reader.fetch", entry: "sync", kind: "refresh", androidJobId: 17 };
const raw = { id: "example.reader", name: 'A & "B"', schemes: ["reader"], backgroundTasks: [task] };
const app = parseAppConfig("lapis.app.json", JSON.stringify(raw));

function media(cleartextMedia) {
  return parseAppConfig("lapis.app.json", JSON.stringify({ id: "example.player", name: "Player", android: { cleartextMedia } }));
}

test("android.cleartextMedia validates host names and local IP literals", () => {
  for (const invalid of [true, null, "nas", [1], [""], ["https://nas"], ["a/b"], ["nas:8080"], ["a@b"],
    ["bad name"], ["*.a.*"], ["*.192.168.1.20"], ["-x"], ["a."], ["a..b"], ["x".repeat(64)],
    ["127.1"], ["0x08080808"], ["08.8.8.8"], ["256.0.0.0"], [":::"], ["[::1]:80"], ["[::1]/128"]]) {
    assert.throws(() => media(invalid), /android\.cleartextMedia/, JSON.stringify(invalid));
  }
  assert.throws(() => media([]), /non-empty/);
  assert.throws(() => media(["*"]), /every host/);
  for (const ip of ["8.8.8.8", "0.0.0.0", "11.0.0.1", "172.15.255.255", "172.32.0.0", "192.169.0.1", "169.255.0.0",
    "100.63.255.255", "100.128.0.0", "::", "fe7f::1", "fec0::", "2001:db8::1", "::ffff:8.8.8.8", "::ffff:808:808"]) {
    assert.throws(() => media(["nas", ip]), /public IP/, ip);
  }
  const hosts = ["nas", "media.example.com", "10.1.2.3", "127.0.0.2", "172.16.0.0", "172.31.255.255",
    "192.168.1.20", "169.254.1.1", "100.64.0.0", "100.127.255.255", "::1", "fc00::1", "fdff::1", "fe80::", "febf::1"];
  assert.deepEqual(media([...hosts, "::ffff:192.168.1.20", "::ffff:6440:0", "NAS"]).cleartextMedia, hosts);
});

test("media CIDRs must fit entirely within one permitted range and start at its network address", () => {
  const networks = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16",
    "100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10", "fd00::/8", "192.168.1.20/32", "fd00:1::8000/113"];
  assert.deepEqual(media([...networks, "FD00:0000:0:0:0:0:0:0/8", "::ffff:192.168.0.0/112",
    "::FFFF:6440:0/106", "::ffff:192.168.1.20/128"]).cleartextMedia, networks);
  for (const cidr of ["0.0.0.0/0", "::/0", "0.0.0.0/1", "8.8.8.0/24", "2001:db8::/32", "127.0.0.0/7",
    "10.0.0.0/7", "172.16.0.0/11", "192.168.0.0/15", "169.254.0.0/15", "100.64.0.0/9", "::1/127",
    "fc00::/6", "fe80::/9", "::ffff:0:0/96", "::ffff:10.0.0.0/95", "::ffff:10.0.0.0/103", "::ffff:8.8.8.8/128"]) {
    assert.throws(() => media([cidr]), /android\.cleartextMedia.*wholly within.*public IP/, cidr);
  }
  for (const cidr of ["nas/8", "*.home.arpa/24", "*.10.0.0.0/8", "127.1/16", "010.0.0.0/8", "/24"]) {
    assert.throws(() => media([cidr]), /android\.cleartextMedia/, cidr);
  }
  for (const cidr of ["10.0.0.0/", "10.0.0.0/+8", "10.0.0.0/-1", "10.0.0.0/08", "10.0.0.0/33", "10.0.0.0/8/9",
    "fd00::/ 8", "fd00::/8.0", "fd00::/0x8", "fd00::/008", "fd00::/129", "::ffff:10.0.0.0/129"]) {
    assert.throws(() => media([cidr]), /android\.cleartextMedia.*decimal prefix length/, cidr);
  }
  for (const [cidr, base] of [["192.168.1.20/16", "192.168.0.0/16"], ["100.100.1.1/10", "100.64.0.0/10"],
    ["::ffff:192.168.1.20/112", "192.168.0.0/16"], ["fd00:1::abcd/113", "fd00:1::8000/113"],
    ["FEBF:abcd::1/10", "fe80::/10"]]) {
    assert.throws(() => media([cidr]), e => e.message.includes(cidr) && e.message.includes("Did you mean " + base + "?"), cidr);
  }
});

test("Android media policy emits exact manifest and resource bytes only when declared", () => {
  const bundle = value => bundleFiles(media(value), "android", new Map());
  const before = '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="example.player">\n' +
    '<uses-sdk android:minSdkVersion="29"/>\n<application android:label="Player" android:allowNativeHeapPointerTagging="false"';
  const end = '</application></manifest>\n';
  assert.deepEqual([...bundle(undefined)], [["native-requirements.json", "{}\n"], ["AndroidManifest.xml", before + ">\n" + end]]);
  const config = "res/xml/cleartext_media.xml";
  const list = bundle(["Nas.local", "192.168.1.20", "*.home.arpa", "nas.local"]);
  assert.equal(list.get("AndroidManifest.xml"), before + ' android:networkSecurityConfig="@xml/cleartext_media">\n' +
    '<meta-data android:name="android.cleartextMedia" android:value="hosts:nas.local,192.168.1.20,*.home.arpa"/>\n' + end);
  assert.equal(list.get(config), '<network-security-config>\n<base-config cleartextTrafficPermitted="false"/>\n' +
    '<domain-config cleartextTrafficPermitted="true">\n<domain includeSubdomains="false">nas.local</domain>\n' +
    '<domain includeSubdomains="false">192.168.1.20</domain>\n<domain includeSubdomains="true">home.arpa</domain>\n' +
    '</domain-config>\n</network-security-config>\n');
  assert.equal(bundle(["home.arpa", "*.home.arpa"]).get(config).match(/<domain /g).length, 1);
  assert.match(bundle(["::1"]).get(config), /<domain includeSubdomains="false">::1<\/domain>\n<domain includeSubdomains="false">\[::1\]<\/domain>/);
  assert.equal(bundle("local-network").get(config), '<network-security-config>\n<base-config cleartextTrafficPermitted="true"/>\n</network-security-config>\n');
  const mixed = bundle(["Nas.local", "FD00:0::/8", "::ffff:100.64.0.0/106", "100.64.0.0/10"]);
  assert.equal(mixed.get("AndroidManifest.xml"), before + ' android:networkSecurityConfig="@xml/cleartext_media">\n' +
    '<meta-data android:name="android.cleartextMedia" android:value="hosts:nas.local,fd00::/8,100.64.0.0/10"/>\n' + end);
  assert.equal(mixed.get(config), bundle("local-network").get(config));
  assert.equal(bundle(["::1/128"]).get(config), bundle("local-network").get(config));
  assert.deepEqual(bundleFiles(media("local-network"), "ios", new Map()), bundleFiles(media(undefined), "ios", new Map()));
});

test("Android grants follow only the reached package entries", async () => {
  assert.deepEqual((await androidNeeds("../../notifications/src/index.ts")).get("permissions"), ["android.permission.POST_NOTIFICATIONS"]);
  assert.ok((await androidNeeds("../../notifications/src/alarm.ts")).get("permissions").includes("android.permission.SCHEDULE_EXACT_ALARM"));
  assert.equal((await androidNeeds("../../device/src/power.ts")).has("permissions"), false);
  assert.deepEqual((await androidNeeds("../../device/src/network.ts")).get("permissions"), ["android.permission.ACCESS_NETWORK_STATE"]);
});

test("Android URI schemes, permissions and components are escaped and deduplicated", () => {
  const manifest = { name: "camera", exports: { ".": { "lith-android": "./index.js", default: "./other.ts" }, "./other": "./other.ts" },
    lith: { android: { ".": { permissions: ["android.permission.CAMERA"], components: ["receiver:.Alarm"] },
      "./other": { permissions: ["other"] } } } };
  const host = { frontendFs: { readFileUtf8: () => JSON.stringify(manifest), fileExists: file => file === "/pkg/index.ts", realpath: file => file } };
  const android = { dir: "/pkg", entry: false, conditions: ["lith", "lith-android"] };
  const key = "camera:index.ts";
  const files = new Map([[key, { file: "/pkg/index.ts", android, native: { platform: "android", requires: { jvmClasses: ["Camera"] } } }],
    ["camera:other.ts", { file: "/pkg/other.ts", android }]]);
  const needs = nativeRequirements(host, files, new Set([key]), "android", new Set());
  assert.deepEqual(needs.get("jvmClasses"), ["Camera"]);
  needs.get("permissions").push("android.permission.CAMERA");
  const xml = bundleFiles(app, "android", needs).get("AndroidManifest.xml");
  assert.match(xml, /A &amp; &quot;B&quot;/);
  assert.match(xml, /android:scheme="reader"/);
  assert.equal(xml.match(/android.permission.CAMERA/g).length, 1);
  assert.doesNotMatch(xml, /other/);
  assert.match(xml, /receiver android:name=".Alarm"/);
  assert.doesNotMatch(xml, /<service/, "unrelated modules do not install a service");
  assert.throws(() => nativeRequirements(host, files, new Set([key]), "ios", new Set()), /incompatible/);
  assert.throws(() => parseAppConfig("app", JSON.stringify({ ...raw, backgroundTasks: [task, { ...task, id: "example.second" }] })), /duplicate/);
});

test("the optional Android job service gets a private process and the configured task table", async () => {
  const background = "../../background/src/index.ts", needs = await androidNeeds(background);
  const { default: fw } = await import("../../../crates/lapis-host/android/firmware.json", { with: { type: "json" } });
  assert.ok(fw.optional.includes("lith/lapis/LapisJobService"));
  assert.ok(extendedClasses(await android(background)).referenced.includes("lith/lapis/LapisJobService"));
  assert.equal(extendedClasses(await android("../../device/src/power.ts")).referenced.includes("lith/lapis/LapisJobService"), false);
  const xml = bundleFiles(app, "android", needs, fw).get("AndroidManifest.xml");
  assert.match(xml, /<service android:name="lith\.lapis\.LapisJobService" android:permission="android.permission.BIND_JOB_SERVICE" android:process=":task" android:exported="true">/);
  assert.match(xml, /<meta-data android:name="task.example.reader.fetch" android:value="17"\/><meta-data android:name="job.17" android:value="sync"\/><\/service>/);
  assert.match(xml, /android.permission.RECEIVE_BOOT_COMPLETED/);
  assert.match(xml, /android.permission.ACCESS_NETWORK_STATE/);
  assert.match(xml, /LapisJobService\$Boot" android:exported="false".*android.intent.action.BOOT_COMPLETED/);
  assert.equal(xml.match(/android:process=/g).length, 1);
  assert.throws(() => bundleFiles(app, "android", new Map([["components", ["service:ex.Job:backgroundTasks=true"]]])), /invalid background task service/);
  const other = bundleFiles(app, "android", new Map([["components", ["service:ex.Job:permission=android.permission.BIND_JOB_SERVICE"]]]));
  assert.doesNotMatch(other.get("AndroidManifest.xml"), /task.example.reader.fetch/);
  for (const process of ["", ":", "bad name", ':task"']) {
    assert.throws(() => bundleFiles(app, "android", new Map([["components", ["service:ex.Job:process=" + process]]])), /invalid component/);
  }
  assert.throws(() => bundleFiles(app, "android", new Map([["components",
    ["service:ex.Job:process=:first", "service:ex.Job:process=:second"]]])), /invalid component/);
});

test("Android package visibility queries become <queries>", () => {
  const xml = bundleFiles(app, "android", new Map([["queries", ["action:android.support.customtabs.action.CustomTabsService", "package:com.android.chrome"]]])).get("AndroidManifest.xml");
  assert.match(xml, /<uses-sdk[^>]*\/>\n<queries>\n<intent><action android:name="android.support.customtabs.action.CustomTabsService"\/><\/intent>\n<package android:name="com.android.chrome"\/>\n<\/queries>\n<application/);
  assert.throws(() => bundleFiles(app, "android", new Map([["queries", ["service:x"]]])), /invalid query/);
});

// Without the declaration Android 11 and later answer as if the other application were not installed.
test("a capability that asks for another application declares it, and only programs that use the capability do", async () => {
  const declared = {
    "../../browser/src/index.ts": '<intent><action android:name="android.support.customtabs.action.CustomTabsService"/></intent>',
    "../../passkeys/src/index.ts": '<intent><action android:name="android.service.credentials.CredentialProviderService"/></intent>',
    "../../play-billing/src/index.ts": '<package android:name="com.android.vending"/>',
    "../../speech/src/index.ts": '<intent><action android:name="android.intent.action.TTS_SERVICE"/></intent>',
    "../../speech/src/recognize.ts": '<intent><action android:name="android.speech.RecognitionService"/></intent>',
  };
  for (const [module, query] of Object.entries(declared)) {
    const xml = bundleFiles(app, "android", await androidNeeds(module)).get("AndroidManifest.xml");
    assert.equal(/<queries>\n([^]*)\n<\/queries>/.exec(xml)?.[1], query, module);
  }
  assert.doesNotMatch(bundleFiles(app, "android", new Map()).get("AndroidManifest.xml"), /<queries>/);
});

test("Apple purpose keys are mandatory and privacy reasons grouped by API", () => {
  assert.throws(() => bundleFiles(app, "ios", new Map([["infoPlist", ["NSCameraUsageDescription"]]])), /missing purpose/);
  const files = bundleFiles(app, "ios", new Map([["requiredReasonUse", ["FileTime:A", "FileTime:B"]]]));
  assert.match(files.get("PrivacyInfo.xcprivacy"), /FileTime.*<string>A<\/string><string>B<\/string>/);
  assert.match(files.get("Info.plist"), /UIBackgroundModes.*fetch/);
});

test("abstract callback forwarding uses erased JVM descriptors and passes every class to d8", async () => {
  const specs = ["android/net/ConnectivityManager$NetworkCallback#onAvailable(Landroid/net/Network;)V",
    "android/net/ConnectivityManager$NetworkCallback#onLosing(Landroid/net/Network;I)V"];
  const sources = callbackSources(specs);
  assert.equal(sources.size, 1);
  const [name, source] = [...sources][0];
  assert.match(source, /extends android.net.ConnectivityManager.NetworkCallback/);
  assert.match(source, /onLosing\(android.net.Network a0, int a1\).*listener.onLosing\(a0, a1\)/);
  assert.throws(() => callbackSources(["bad#returnsValue()I"]), /invalid/);
  const calls = [];
  const host = { join: (...p) => p.join("/"), env: key => ({ ANDROID_HOME: "sdk" })[key],
    mkdirp() {}, writeFile() {}, exists: path => path === "out/classes.dex" || path === "sdk/platforms/android-29/android.jar",
    runTool(cmd, args) { calls.push([cmd, ...args]); return { status: 0 }; } };
  await weaveCallbacks(host, "out", specs, "host.dex");
  assert.equal(calls[0][0], "javac");
  assert.deepEqual(calls[1], ["d8", "--min-api", "29", "--lib", "sdk/platforms/android-29/android.jar", "--output", "out", "host.dex",
    ...["", "$Listener", "$Listener0", "$Listener1", "$Fan"].map(c => "out/lith/callbacks/" + name + c + ".class")]);
  // several methods: one single-method interface each (sorted spec order), a constructor of functions, a Fan fanning into the shared Listener
  assert.match(source, /public interface Listener0 \{\n    void onAvailable\(android.net.Network a0\);/);
  assert.match(source, /public interface Listener1 \{\n    void onLosing\(android.net.Network a0, int a1\);/);
  assert.match(source, /public Lith_[\w]+\(Listener0 f0, Listener1 f1\) \{ listener = new Fan\(f0, f1\); \}/);
  assert.doesNotMatch([...callbackSources([specs[0]]).values()][0], /Listener0|Fan/, "one method keeps the single Listener");
  await assert.rejects(() => weaveCallbacks({ ...host, exists: path => path !== "out/classes.dex" }, "out", specs, "host.dex"), /d8/);
});

test("Android providers, exported/merged receivers, share types, and multi-method interface weaving", () => {
  const fw = { dir: "/fw", application: "ex.App", components: ['<activity android:name="ex.Act" android:label="@LABEL@">@INTENT_FILTERS@</activity>'], sources: ["ex"] };
  const needs = new Map([
    ["components", [
      "provider:ex.FP:authorities=@PACKAGE@.fp;grantUriPermissions=true",
      "receiver:ex.Rx:exported=true",
      "receiver:ex.Rx:exported=true;action=android.intent.action.BOOT_COMPLETED",
    ]],
    ["permissions", ["p.SCAN:usesPermissionFlags=neverForLocation", "p.FINE", "p.FINE:maxSdkVersion=30", "p.OLD:maxSdkVersion=30"]],
  ]);
  const xml = bundleFiles(app, "android", needs, fw).get("AndroidManifest.xml");
  assert.match(xml, /<provider android:name="ex\.FP" android:authorities="example\.reader\.fp" android:exported="false" android:grantUriPermissions="true"\/>/);
  assert.equal(xml.match(/android:name="ex\.Rx"/g).length, 1, "merged receiver must not duplicate");
  assert.match(xml, /<receiver android:name="ex\.Rx" android:exported="true"><intent-filter><action android:name="android\.intent\.action\.BOOT_COMPLETED"\/><\/intent-filter><\/receiver>/);
  assert.match(xml, /<activity android:name="ex\.Act"[^>]*><intent-filter><action android:name="android\.intent\.action\.VIEW"\/>.*android:scheme="reader"/);
  assert.doesNotMatch(xml, /action\.SEND/, "an application receives shared content only when it says which");
  const shared = bundleFiles(parseAppConfig("app", JSON.stringify({ ...raw, shareTypes: ["image/*", "text/plain"] })), "android", needs, fw).get("AndroidManifest.xml");
  for (const action of ["SEND", "SEND_MULTIPLE"]) {
    assert.ok(shared.includes(`<action android:name="android.intent.action.${action}"/><category android:name="android.intent.category.DEFAULT"/><data android:mimeType="image/*"/><data android:mimeType="text/plain"/>`));
  }
  assert.throws(() => parseAppConfig("app", JSON.stringify({ ...raw, shareTypes: ["images"] })), /shareTypes/);
  assert.match(xml, /"p\.SCAN" android:usesPermissionFlags="neverForLocation"\/>/);
  assert.match(xml, /"p\.OLD" android:maxSdkVersion="30"\/>/);
  assert.match(xml, /"p\.FINE"\/>/);
  assert.equal(xml.match(/p\.FINE/g).length, 1);
  assert.throws(() => bundleFiles(app, "android", new Map([["components", ["provider:ex.FP"]]]), fw), /authorities/);
  const ifaceSources = callbackSources([
    "android/location/LocationListener@onLocationChanged(Landroid/location/Location;)V",
    "android/location/LocationListener~onProviderDisabled(Ljava/lang/String;)V",
  ]);
  const src = [...ifaceSources.values()][0];
  assert.match(src, /implements android\.location\.LocationListener/);
  assert.match(src, /onLocationChanged\(android\.location\.Location a0\) \{ listener\.onLocationChanged\(a0\); \}/);
  assert.match(src, /onProviderDisabled\(java\.lang\.String a0\) \{\}/);
});

test("a foreground service declares the union of its types, only on services", () => {
  const xml = bundleFiles(app, "android", new Map([["components", [
    "service:ex.Run:exported=false;foregroundServiceType=dataSync", "service:ex.Run:foregroundServiceType=connectedDevice;foregroundServiceType=dataSync",
  ]]])).get("AndroidManifest.xml");
  assert.match(xml, /<service android:name="ex\.Run" android:exported="false" android:foregroundServiceType="connectedDevice\|dataSync"\/>/);
  assert.throws(() => bundleFiles(app, "android", new Map([["components", ["receiver:ex.Rx:foregroundServiceType=dataSync"]]])), /invalid component/);
});

test("N-03 notification and geofence receivers stay private after merging", async () => {
  const components = [];
  for (const path of ["../../notifications/src/index.ts", "../../notifications/src/foreground.ts",
    "../../notifications/src/alarm.ts", "../../location/src/background.ts"]) {
    components.push(...(await androidNeeds(path)).get("components"));
  }
  const xml = bundleFiles(app, "android", new Map([["components", components]])).get("AndroidManifest.xml");
  assert.match(xml, /<receiver android:name="lith\.lapis\.LapisReceiver" android:exported="false">/);
  assert.match(xml, /android.intent.action.BOOT_COMPLETED/);
});

test("an app name with `$` is the label as written", () => {
  const xml = bundleFiles(parseAppConfig("lapis.app.json", JSON.stringify({ id: "example.cash", name: "A$$B $& C$'" })), "android", new Map(),
    { dir: "/fw", application: "a.B", components: ['<activity android:label="@LABEL@"/>'], sources: [] }).get("AndroidManifest.xml");
  assert.match(xml, /<activity android:label="A\$\$B \$&amp; C\$&apos;"\/>|<activity android:label="A\$\$B \$&amp; C\$'"\/>/);
});

test("an app id is held to what its platform takes", () => {
  const of = id => os => () => bundleFiles(parseAppConfig("lapis.app.json", JSON.stringify({ id, name: "n" })), os, new Map());
  assert.throws(of("com.my-co.app")("android"), /invalid app id for android/);
  assert.throws(of("com.my_co.app")("ios"), /invalid app id for ios/);
  of("com.my-co.app")("ios")();
  of("com.my_co.app")("android")();
});

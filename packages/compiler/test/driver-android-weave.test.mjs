// The `abstract class` callback weaving, with the real tools. `requires.abstractCallbacks` becomes a javac-built
// forwarding subclass (lith.callbacks.Lith_…) that d8 merges into the firmware's classes.dex (weaveCallbacks); here the real
// android.jar (API 29), javac and d8 build it, and — when an Android emulator is attached — ART loads and runs it
// (app_process): the shim must verify against the framework's abstract class and forward every override to its Listener.
// Without the SDK / JDK the first test is NOT RUN, without an emulator the second is; neither is ever passed silently.
//   source tools/platform-env/android-env.sh
import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeCliHost } from "../../host-node/src/cli-host.mjs";
import { callbackSources, weaveCallbacks } from "../src/driver/packaging/mobile.ts";
import { buildFirmwareDex } from "../src/driver/packaging/apk.ts";

const jar = process.env.LITH_ANDROID_JAR;
const home = process.env.ANDROID_HOME;
const firmware = process.env.LITH_ANDROID_FIRMWARE ?? join(process.env.LITH_HOME ?? "", "lib/lith/android/firmware");
const tools = !jar || !home || !existsSync(jar) || !existsSync(join(firmware, "firmware.json")) || spawnSync("javac", ["-version"]).error || spawnSync("d8", ["--version"]).error;
const skipTools = tools ? "NOT RUN: needs LITH_ANDROID_JAR (android-29/android.jar), ANDROID_HOME, a JDK, d8, and LITH_HOME with lib/lith/android/firmware (source tools/platform-env/android-env.sh)" : false;
const serial = process.env.ANDROID_SERIAL;
const adb = (...a) => spawnSync("adb", a, { encoding: "utf8", timeout: 60000 });
const skipDevice = skipTools || (!serial?.startsWith("emulator-") && process.env.LITH_ANDROID_TEST_ALLOW_DEVICE !== "1"
  ? "NOT RUN: no Android emulator (ANDROID_SERIAL=emulator-…; tools/platform-env/android-emu.sh start)" : false);

const SPECS = ["android/net/ConnectivityManager$NetworkCallback#onAvailable(Landroid/net/Network;)V",
  "android/net/ConnectivityManager$NetworkCallback#onLosing(Landroid/net/Network;I)V",
  "android/net/ConnectivityManager$NetworkCallback#onLost(Landroid/net/Network;)V"];

const PROBE = `public class Probe {
  public static void main(String[] args) {
    final StringBuilder log = new StringBuilder();
    lith.callbacks.Lith_android_net_ConnectivityManager_2NetworkCallback.Listener listener =
      new lith.callbacks.Lith_android_net_ConnectivityManager_2NetworkCallback.Listener() {
        public void onAvailable(android.net.Network n) { log.append("available:" + (n == null) + ";"); }
        public void onLosing(android.net.Network n, int ms) { log.append("losing:" + ms + ";"); }
        public void onLost(android.net.Network n) { log.append("lost;"); }
      };
    android.net.ConnectivityManager.NetworkCallback cb = new lith.callbacks.Lith_android_net_ConnectivityManager_2NetworkCallback(listener);
    cb.onAvailable(null);
    cb.onLosing(null, 77);
    cb.onLost(null);
    System.out.println("PROBE " + log);
  }
}
`;

async function build(root) {
  const h = createNodeCliHost({ ...process.env, LITH_ANDROID_JAR: jar });
  const sources = readdirSync(join(firmware, "lith/lapis")).filter(f => f.endsWith(".java")).sort().map(f => join(firmware, "lith/lapis", f));
  const hostDex = await buildFirmwareDex(h, undefined, join(root, "fw"), sources);
  const woven = join(root, "woven");
  await weaveCallbacks(h, woven, SPECS, hostDex);
  return { woven, hostDex };
}

test("abstract-class callbacks: javac + d8 weave the shim into the firmware dex (real android.jar API 29)", { skip: skipTools }, async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-weave-"));
  const root = tmp.path;
  const { woven } = await build(root);
  assert.ok(existsSync(join(woven, "classes.dex")));
  const name = [...callbackSources(SPECS).keys()][0];
  for (const c of [`${name}.class`, `${name}$Listener.class`]) assert.ok(existsSync(join(woven, "lith/callbacks", c)), c);
  // the merged dex has both: the firmware (lith/lapis/LapisActivity …) and the shim
  const dex = readFileSync(join(woven, "classes.dex")).toString("latin1");
  assert.ok(dex.includes("Llith/lapis/LapisActivity;") && dex.includes("Llith/callbacks/" + name + ";"));
});

test("abstract-class callbacks: ART loads the woven shim and it forwards every override to its Listener", { skip: skipDevice }, async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-weave-"));
  const root = tmp.path;
  const { woven } = await build(root);
  mkdirSync(join(root, "probe"));
  writeFileSync(join(root, "Probe.java"), PROBE);
  const javac = spawnSync("javac", ["--release", "8", "-proc:none", "-nowarn", "-classpath", `${jar}:${woven}`, "-d", join(root, "probe"), join(root, "Probe.java")], { encoding: "utf8" });
  assert.equal(javac.status, 0, javac.stderr);
  const d8 = spawnSync("d8", ["--min-api", "29", "--lib", jar, "--output", root, ...readdirSync(join(root, "probe")).filter(f => f.endsWith(".class")).map(f => join(root, "probe", f)), join(woven, "classes.dex")], { encoding: "utf8" });
  assert.equal(d8.status, 0, d8.stderr);
  assert.equal(adb("push", join(root, "classes.dex"), "/data/local/tmp/lith-probe.dex").status, 0);
  try {
    const run = adb("shell", "CLASSPATH=/data/local/tmp/lith-probe.dex app_process /system/bin Probe");
    // app_process kills the process silently on an uncaught exception (a missing class shows as "Killed"): read logcat then
    assert.match(run.stdout, /PROBE available:true;losing:77;lost;/, `${run.stdout}\n${run.stderr}`);
  } finally {
    adb("shell", "rm", "-f", "/data/local/tmp/lith-probe.dex");
  }
});

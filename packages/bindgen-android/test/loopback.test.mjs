// The golden `sensors` module of `lith bindgen android` runs through
// AndroidTransport against lith-core's JNI bridge on its fake JavaVM / JNIEnv (crates/lith-core/examples/jni_loopback.rs,
// over two FIFOs). No device or JVM: the fake models the probe's classes; what a real device adds (ART, the main Looper,
// kotlinx coroutines) is NOT RUN here. Needs cargo (builds the example) and mkfifo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { AndroidTransport } from "../src/transport.ts";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
import { androidProbe, androidProbes, verify, asTs, writeRuntime } from "../../../tests/bindgen/probes.mjs";
import { Loopback, buildExample } from "../../../tests/bindgen/loopback.mjs";
const sensors = androidProbe(androidProbes.find(p => p.module === "sensors"));
verify("android/sensors/android.gen.ts", sensors.ts);
verify("android/sensors/sensors.gen.jni.json", sensors.jni);
assert.equal(readFileSync(join(LITH, "crates/lith-core/tests/fixtures/jni/sensors.gen.jni.json"), "utf8"),
  JSON.stringify(JSON.parse(sensors.jni)) + "\n");

test("the golden sensors module runs over AndroidTransport against the JNI bridge (fake JNIEnv loopback)", { timeout: 600_000 }, async () => {
  const bin = buildExample("jni_loopback", "jni-fake");
  const dir = mkdtempSync(join(tmpdir(), "lith-android-loopback-"));
  const lb = new Loopback("jni_loopback", bin, dir);
  try {
    // the module as lith bindgen android writes it; node strips its types, so the runtime imports name the .ts files
    writeRuntime(dir);
    writeFileSync(join(dir, "sensors.gen.ts"), asTs(sensors.ts));
    const m = await import(pathToFileURL(join(dir, "sensors.gen.ts")).href);
    const transport = new AndroidTransport(lb.native(), [sensors.jni]);
    m.installTransport(transport);

    // statics, constructors, containers, nullable references and enums
    assert.equal(m.Registry.size(), 3);
    const s = m.Sensors.init("accel");
    assert.deepEqual(s.accuracy(), { kind: "HIGH" });
    assert.deepEqual([...s.snapshot()], [0, 1, 0xfe, 0xff]);
    assert.equal(m.defaultStore(), undefined);
    const st = m.Store.init("db");
    assert.equal(st.name(), "db");
    assert.equal(st.label(), undefined);
    st.setLabel("main");
    assert.equal(st.label(), "main");
    assert.deepEqual(st.tags(), ["t1"]);
    // a Java exception is a PlatformError of the generated module
    assert.throws(() => st.count("secret"), (e) => e instanceof m.PlatformError && e.code === "PERMISSION_DENIED" && /no access to secret/.test(e.message));
    assert.throws(() => st.count("boom"), (e) => e instanceof m.PlatformError && e.code === "INTERNAL");

    // @UiThread: the call waits for the main Looper
    let shown = false;
    const panel = m.Sensors.showPanel("Settings").then(() => { shown = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(shown, false, "nothing runs before the Looper does");
    assert.equal(lb.request("pump"), "1");
    await panel;
    assert.equal(m.Sensors.lastUnit(), "Settings");

    // Kotlin suspend: immediately, then through the continuation
    assert.equal(await st.fetch("now"), "v:now");
    const later = st.fetch("k");
    lb.request("resume v:k");
    assert.equal(await later, "v:k");
    await m.warmUp();

    // a listener is one LithProxy; its calls come back to the callback; the listener Port is open only while it lives
    const readings = [];
    s.register((value, unit, accuracy) => { readings.push([value, unit, accuracy.kind]); });
    assert.equal(lb.listens, 1);
    lb.request("fire 2.5 g MEDIUM");
    lb.request("fire 1 m/s2 LOW");
    assert.deepEqual(readings, [[2.5, "g", "MEDIUM"], [1, "m/s2", "LOW"]]);
    assert.equal(transport.liveCallbacks, 1);
    lb.request("collect");
    assert.equal(transport.liveCallbacks, 0);
    assert.equal(lb.closes, 1, "the listener closes with the last callback");

    // execBatch: one transition, results in order, a slot as a later handle argument
    const b = new m.SensorsBatch();
    const s2 = b.Sensors_init("gyro");
    const acc = b.Sensors_accuracy(s2);
    const size = b.Registry_size();
    await b.run();
    assert.deepEqual(acc.get(), { kind: "HIGH" });
    assert.equal(size.get(), 3);

    // handles are GlobalRefs, released once; no local frame is left open
    const before = lb.stats("globals", "handles", "frames");
    await s.close();
    await s.close();
    await s2.get().close();
    await st.close();
    const after = lb.stats("globals", "handles", "frames");
    assert.equal(after.handles, before.handles - 3);
    assert.equal(after.globals, before.globals - 3);
    assert.equal(after.frames, 0);
  } finally {
    lb.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

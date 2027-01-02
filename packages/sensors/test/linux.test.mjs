// @lapisui/sensors on Linux:
// 1. the iio-sensor-proxy orientation mapping (no bus);
// 2. test/linux/sensors-main.ts built with `lith build` (dev and release, platform condition lith-linux) and run against the
//    host's real system bus. a build machine often has no iio-sensor-proxy and no accelerometer: ground truth is `busctl` saying the name
//    is not there, and the program must report raw IMU / step counter as NOT_IMPLEMENTED and watchOrientation() as a typed
//    UNSUPPORTED_OS;
// 3. the live orientation path: a real iio-sensor-proxy over a mocked IIO accelerometer (umockdev), turned while the program
//    watches (needs umockdev and the iio-sensor-proxy gcroots, cargo for the polkit stand-in; otherwise NOT RUN).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { orientationOf } from "../src/host/linux-map.ts";
import { accelerometerDescription, hwSkip, startSensorProxy } from "../../../tools/platform-env/linux-hw.mjs";
import { isolatedEnv } from "../../../tools/platform-env/linux-session.mjs";
import { buildLinuxProgram } from "../../../tests/linux-env/harness.mjs";

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("iio-sensor-proxy orientations map onto screen orientations", () => {
  assert.deepEqual(["normal", "bottom-up", "right-up", "left-up", "undefined", "x"].map(orientationOf),
    ["portrait-primary", "portrait-secondary", "landscape-primary", "landscape-secondary", null, null]);
});

const linux = process.platform === "linux";
const proxy = linux ? spawnSync("busctl", ["--system", "get-property", "net.hadess.SensorProxy", "/net/hadess/SensorProxy", "net.hadess.SensorProxy", "HasAccelerometer"], { encoding: "utf8" }) : undefined;
const state = !linux ? undefined : proxy.status !== 0 ? "absent" : proxy.stdout.trim() === "b true" ? "accelerometer" : "no-accelerometer";
const skip = !linux ? "Linux only" : state === "accelerometer" ? "NOT RUN: this host has a real accelerometer, whose orientation this test cannot predict" : false;

for (const mode of ["dev", "release"]) {
  test(`a lith program gets typed errors from the real system bus's missing sensor proxy (${mode}; proxy: ${state})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/sensors-main.ts", mode, name: "sensors" });
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      const run = spawnSync(built.exe, [], { env: isolatedEnv(), encoding: "utf8", timeout: 60000 });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);
      const orientation = state === "absent" ? "UNSUPPORTED_OS" : "HARDWARE_UNAVAILABLE";
      assert.equal(run.stdout, `accelerometer NOT_IMPLEMENTED\ngyroscope NOT_IMPLEMENTED\nattitude NOT_IMPLEMENTED\npedometer NOT_IMPLEMENTED\norientation ${orientation}\n`, run.stderr);
    } finally {
      built.cleanup();
    }
  });
}

// The live path: the real iio-sensor-proxy over a mocked IIO accelerometer (umockdev replaces only sysfs / udev; polkit's
// authority is the stand-in of crates/lith-dbus examples/fake_polkit.rs) on a private system bus. Ground truth: busctl on
// the same bus.
const mockedSkip = hwSkip("iio-sensor-proxy");

test("watchOrientation() follows a real iio-sensor-proxy as the mocked accelerometer is turned", { skip: mockedSkip }, async () => {
  const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/sensors-main.ts", mode: "dev", name: "sensors" });
  const proxy = await startSensorProxy(accelerometerDescription({ x: 0, y: -25.6, z: 0 }));
  try {
    assert.equal(built.status, 0, built.messages.join(""));
    const orientation = () => proxy.busctl("get-property", "net.hadess.SensorProxy", "/net/hadess/SensorProxy", "net.hadess.SensorProxy", "AccelerometerOrientation").stdout.trim();
    const child = spawn(built.exe, [], { env: proxy.env });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const exited = new Promise((r) => child.on("exit", r));
    const deadline = Date.now() + 30000;
    while (!out.includes("ready\n") && Date.now() < deadline && child.exitCode === null) await new Promise((r) => setTimeout(r, 50));
    assert.ok(out.includes("ready\n"), `${out}${err}`);
    assert.equal(orientation(), 's "normal"', "ground truth while the program holds the claim");
    // turn the device: its right side up
    proxy.setAttribute("iio-accel", "in_accel_x_raw", "-25.6");
    proxy.setAttribute("iio-accel", "in_accel_y_raw", "0");
    assert.equal(await exited, 0, `${out}${err}`);
    assert.equal(out, "accelerometer NOT_IMPLEMENTED\ngyroscope NOT_IMPLEMENTED\nattitude NOT_IMPLEMENTED\npedometer NOT_IMPLEMENTED\n" +
      "orientation portrait-primary\nother portrait-primary\nready\norientation landscape-primary\n", err);
  } finally {
    await proxy.stop();
    built.cleanup();
  }
});

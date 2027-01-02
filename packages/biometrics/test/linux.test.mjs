// @lapisui/biometrics on Linux:
// 1. the fprintd mapping (no bus);
// 2. end to end: test/linux/bio-main.ts built with `lith build` (dev and release, platform condition lith-linux) and run
//    against the host's real system bus. Ground truth: `busctl` asks the same questions (is net.reactivated.Fprint on the
//    bus, what is its default device, which prints are enrolled) and the program must report the matching status. a build machine often has no
//    fingerprint reader and no fprintd, so that is the absent case;
// 3. the live path (Claim / VerifyStart / VerifyStatus): the real fprintd over libfprint's virtual device on a private system bus
//    (match, no match, nothing enrolled).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { dbus } from "../../lapis-capability-types/test/support/dbus-shim.mjs";
import { hwSkip, startFprintd } from "../../../tools/platform-env/linux-hw.mjs";
import { isolatedEnv } from "../../../tools/platform-env/linux-session.mjs";
import { buildLinuxProgram } from "../../../tests/linux-env/harness.mjs";

const { errorName, outcomeOf, statusOfError } = await import("../src/host/linux-map.ts");

const PKG = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const failure = (name) => new dbus.DBusError(name, "text");

test("fprintd errors and verify statuses map onto the contract", () => {
  assert.equal(errorName(failure("net.reactivated.Fprint.Error.NoSuchDevice")), "net.reactivated.Fprint.Error.NoSuchDevice");
  assert.equal(statusOfError(failure("net.reactivated.Fprint.Error.NoSuchDevice")), "unavailable");
  assert.equal(statusOfError(failure("org.freedesktop.DBus.Error.ServiceUnknown")), "unavailable");
  assert.equal(statusOfError(failure("org.freedesktop.DBus.Error.AccessDenied")), "unavailable");
  assert.equal(statusOfError(failure("net.reactivated.Fprint.Error.NoEnrolledPrints")), "not-enrolled");
  assert.throws(() => statusOfError(failure("org.freedesktop.DBus.Error.Failed")));
  assert.deepEqual([["verify-match", true], ["verify-no-match", true], ["verify-disconnected", true], ["verify-unknown-error", true], ["verify-retry-scan", false], ["verify-swipe-too-short", false]].map(([r, d]) => outcomeOf(r, d)),
    ["authenticated", "failed", "cancelled", "error", undefined, undefined]);
});

/** What busctl says about fprintd on the system bus: "absent", "no-device", or the number of prints. */
function groundTruth() {
  const owner = spawnSync("busctl", ["--system", "status", "net.reactivated.Fprint"], { encoding: "utf8" });
  if (owner.status !== 0) {
    // activatable-but-not-running counts as present: ask it
    const call = spawnSync("busctl", ["--system", "call", "net.reactivated.Fprint", "/net/reactivated/Fprint/Manager", "net.reactivated.Fprint.Manager", "GetDefaultDevice"], { encoding: "utf8" });
    if (call.status !== 0) return "absent";
  }
  const device = spawnSync("busctl", ["--system", "call", "net.reactivated.Fprint", "/net/reactivated/Fprint/Manager", "net.reactivated.Fprint.Manager", "GetDefaultDevice"], { encoding: "utf8" });
  if (device.status !== 0) return "no-device";
  const path = device.stdout.match(/"([^"]+)"/)[1];
  const list = spawnSync("busctl", ["--system", "call", "net.reactivated.Fprint", path, "net.reactivated.Fprint.Device", "ListEnrolledFingers", "s", ""], { encoding: "utf8" });
  return list.status === 0 ? "enrolled" : "none-enrolled";
}

const skip = process.platform !== "linux" ? "Linux only" : false;
const truth = skip ? undefined : groundTruth();

for (const mode of ["dev", "release"]) {
  test(`a lith program reports the real system bus's fingerprint status (${mode}; fprintd: ${truth})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/bio-main.ts", mode, name: "bio" });
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      const run = spawnSync(built.exe, [], { env: isolatedEnv(), encoding: "utf8", timeout: 60000 });
      assert.equal(run.status, 0, `${run.error ?? ""}\n${run.stdout}\n${run.stderr}`);
      const status = { absent: "unavailable", "no-device": "unavailable", "none-enrolled": "not-enrolled", enrolled: "available" }[truth];
      assert.match(run.stdout, new RegExp(`^status ${status}\\n`), run.stderr);
      if (status !== "available") assert.match(run.stdout, /\nauthenticate HARDWARE_UNAVAILABLE\n$/, "no prompt, no hang: a typed error");
    } finally {
      built.cleanup();
    }
  });
}

// The live path: the real fprintd over libfprint's virtual device (what fprintd's own tests use) on a private system bus, with
// one finger enrolled through fprintd-enroll; polkit's authority is the stand-in of crates/lith-dbus examples/fake_polkit.rs.
const live = hwSkip("fprintd");

/** Runs the program against a private fprintd; puts the finger `finger` on the sensor once the program has claimed it. */
async function verifyWith(finger, enrolled) {
  const built = await buildLinuxProgram({ pkg: PKG, main: "test/linux/bio-main.ts", mode: "dev", name: "bio" });
  const fprintd = await startFprintd({ enroll: enrolled ? "alice" : null });
  try {
    assert.equal(built.status, 0, built.messages.join(""));
    const child = spawn(built.exe, [], { env: fprintd.env });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const exited = new Promise((r) => child.on("exit", r));
    if (finger !== null) {
      await fprintd.fingerNeeded();
      await fprintd.scan(finger);
    }
    const code = await exited;
    assert.equal(code, 0, `${out}${err}`);
    const list = fprintd.busctl("call", "net.reactivated.Fprint", "/net/reactivated/Fprint/Device/0", "net.reactivated.Fprint.Device", "ListEnrolledFingers", "s", "");
    return { out, err, enrolledFingers: list.status === 0 ? list.stdout.trim() : "none" };
  } finally {
    await fprintd.stop();
    built.cleanup();
  }
}

test("authenticate matches the enrolled finger on a real fprintd", { skip: live }, async () => {
  const r = await verifyWith("alice", true);
  assert.equal(r.enrolledFingers, 'as 1 "right-index-finger"', "ground truth: fprintd lists the print");
  assert.equal(r.out, "status available\nauthenticate authenticated\n", r.err);
});

test("authenticate fails for another finger on a real fprintd", { skip: live }, async () => {
  const r = await verifyWith("bob", true);
  assert.equal(r.out, "status available\nauthenticate failed\n", r.err);
});

test("a real fprintd with nothing enrolled is not-enrolled and authenticate is HARDWARE_UNAVAILABLE", { skip: live }, async () => {
  const r = await verifyWith(null, false);
  assert.match(r.enrolledFingers, /^none$/, "ground truth: ListEnrolledFingers fails (NoEnrolledPrints)");
  assert.equal(r.out, "status not-enrolled\nauthenticate HARDWARE_UNAVAILABLE\n", r.err);
});

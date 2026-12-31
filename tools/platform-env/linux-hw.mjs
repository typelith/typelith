// Real system daemons over mocked hardware, for the @lapisui/* capability tests that need a battery or a sensor the test
// machine does not have: a private dbus-daemon as the *system* bus (programs find
// it through DBUS_SYSTEM_BUS_ADDRESS) and the real daemon run under umockdev, which replaces only the sysfs / udev
// hardware layer. This is how the daemons' own test suites run them. Daemons that gate calls with polkit
// (iio-sensor-proxy) get crates/lith-dbus examples/fake_polkit.rs on the same bus as the authorization authority: the gate
// says yes, it is not a service under test. `hwSkip(kind)` says why a daemon cannot run here.
import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { startBus } from "./bus.mjs";

const PREFIX = process.env.LITH_LINUX_DESKTOP ?? join(homedir(), "toolchains/linux-desktop");
const gcroot = (...p) => join(PREFIX, "gcroots", ...p);
const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function which(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const p = join(dir, name);
    if (dir !== "" && existsSync(p)) return p;
  }
  return undefined;
}

/**
 * The program `exe` of the package `pkg` that is not meant to be run by hand, or undefined: in the nix gcroots, where
 * distributions put a daemon, else on PATH.
 */
export function daemonPath(exe, pkg = exe) {
  return [gcroot(pkg, "libexec", exe), join("/usr/libexec", exe), join("/usr/libexec", pkg, exe), join("/usr/lib", pkg, exe), join("/usr/lib", exe)]
    .find((path) => existsSync(path)) ?? which(exe);
}

const DAEMONS = {
  upower: { exe: "upowerd", args: ["-r"], name: "org.freedesktop.UPower", polkit: false },
  fprintd: { exe: "fprintd", args: ["--no-timeout"], name: "net.reactivated.Fprint", polkit: true, mocked: false },
  "iio-sensor-proxy": { exe: "iio-sensor-proxy", args: [], name: "net.hadess.SensorProxy", polkit: true },
};

const tools = () => ({
  "dbus-daemon": which("dbus-daemon"),
  "umockdev-run (gcroot linux-desktop/gcroots/umockdev-bin)": existsSync(gcroot("umockdev-bin/bin/umockdev-run")) ? gcroot("umockdev-bin/bin/umockdev-run") : which("umockdev-run"),
});

/** Why a daemon of `kind` ("upower", "iio-sensor-proxy", "fprintd") cannot run here, or false. */
export function hwSkip(kind = "upower") {
  if (process.platform !== "linux") return "Linux only";
  const t = tools();
  const d = DAEMONS[kind];
  const missing = Object.keys(t).filter((n) => d.mocked !== false || !n.startsWith("umockdev")).filter((n) => t[n] === undefined || !existsSync(t[n]));
  if (daemonPath(d.exe, kind) === undefined) missing.push(`${kind} (gcroot linux-desktop/gcroots/${kind})`);
  if (d.polkit && spawnSync("cargo", ["--version"], { encoding: "utf8" }).status !== 0) missing.push("cargo (fake_polkit)");
  return missing.length > 0 ? `NOT RUN: no ${missing.join(", ")} (install the distribution's umockdev and ${kind}, or root nixpkgs#umockdev^bin and nixpkgs#${kind} under ~/toolchains/linux-desktop/gcroots)` : false;
}

async function until(what, ok, ms = 20000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`hw: ${what} did not come up`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** A umockdev description of a mains adapter and one battery; `battery` overrides / extends its attributes. */
export function powerSupplyDescription(battery = {}, online = 0) {
  const attrs = {
    type: "Battery", present: "1", status: "Discharging", capacity: "60", energy_full: "60000000", energy_full_design: "80000000",
    energy_now: "36000000", voltage_now: "12000000", ...battery,
  };
  const lines = Object.entries(attrs).map(([k, v]) => `A: ${k}=${v}\\n`).join("\n");
  return `P: /devices/LNXSYSTM:00/LNXSYBUS:00/ACPI0003:00/power_supply/AC\nE: SUBSYSTEM=power_supply\nA: type=Mains\\n\nA: online=${online}\\n\n\n` +
    `P: /devices/LNXSYSTM:00/LNXSYBUS:00/PNP0C0A:00/power_supply/BAT0\nE: SUBSYSTEM=power_supply\n${lines}\n`;
}

/** A umockdev description of an IIO accelerometer (iio-sensor-proxy's iio-poll-accel driver) lying as `x`, `y`, `z` says. */
export function accelerometerDescription({ x = 0, y = -25.6, z = 0 } = {}) {
  return "P: /devices/virtual/iio/iio-accel\nE: SUBSYSTEM=iio\nE: NAME=\"IIO Accelerometer\"\nE: IIO_SENSOR_PROXY_TYPE=iio-poll-accel\n" +
    [["in_accel_x_raw", x], ["in_accel_y_raw", y], ["in_accel_z_raw", z], ["in_accel_scale", 10], ["sampling_frequency", 5.2], ["name", "IIO Test Accelerometer"]]
      .map(([k, v]) => `A: ${k}=${v}\\n`).join("\n") + "\n";
}

/**
 * Starts a private system bus and the real daemon `kind` under umockdev with `description` as its hardware. Returns
 * { dir, address, env, root, setAttribute(device, name, value), busctl(...args), stop() }: `env` is process.env plus
 * DBUS_SYSTEM_BUS_ADDRESS; `setAttribute` writes a sysfs attribute of the mocked device directory `device` (the daemon
 * re-reads it on its next poll).
 */
export async function startHw(kind, description) {
  const t = tools();
  const d = DAEMONS[kind];
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), `lith-${kind}-`));
  mkdirSync(join(dir, "hist"));
  writeFileSync(join(dir, "upower.conf"), "");
  writeFileSync(join(dir, "hw.umockdev"), description);
  const address = `unix:path=${dir}/bus`;
  const env = { ...process.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent/lith-no-user-session", DBUS_SYSTEM_BUS_ADDRESS: address };
  const children = [];
  const stop = async () => {
    for (const c of [...children].reverse()) if (c.exitCode === null && c.signalCode === null) c.kill("SIGTERM");
    const kill = setTimeout(() => { for (const c of children) c.kill("SIGKILL"); }, 5000); // a mocked daemon may ignore SIGTERM
    await Promise.all(children.map((c) => (c.exitCode !== null || c.signalCode !== null ? null : new Promise((r) => c.once("exit", r)))));
    clearTimeout(kill);
    rmSync(dir, { recursive: true, force: true });
  };
  const busctl = (...args) => spawnSync("busctl", ["--address=" + address, "--no-pager", ...args], { env, encoding: "utf8" });
  try {
    children.push((await startBus(t["dbus-daemon"], dir, { type: "system" })).child);
    if (d.polkit) {
      const built = spawnSync("cargo", ["build", "--locked", "-p", "lith-dbus", "--example", "fake_polkit", "--message-format=short"], { cwd: LITH, encoding: "utf8" });
      if (built.status !== 0) throw new Error(`hw: cannot build fake_polkit: ${built.stderr}`);
      const polkit = spawn(join(process.env.CARGO_TARGET_DIR ?? join(LITH, "target"), "debug/examples/fake_polkit"), [address], { stdio: ["ignore", "pipe", "inherit"] });
      children.push(polkit);
      await new Promise((res, rej) => {
        let out = "";
        polkit.stdout.on("data", (c) => { out += c; if (out.includes("ready\n")) res(); });
        polkit.on("exit", (code) => rej(new Error(`fake_polkit exited (${code}) before it was ready`)));
        setTimeout(() => rej(new Error("fake_polkit was not ready in 20 s")), 20_000).unref();
      });
    }
    if (d.mocked === false) {
      // libfprint's own virtual device (FP_VIRTUAL_DEVICE), driven through a unix socket; prints live in STATE_DIRECTORY
      mkdirSync(join(dir, "state"));
      children.push(spawn(daemonPath(d.exe, kind), d.args, { env: { ...env, FP_VIRTUAL_DEVICE: join(dir, "virt.sock"), FP_DRIVERS_WHITELIST: "virtual_device", STATE_DIRECTORY: join(dir, "state") }, stdio: "ignore" }));
      await until(d.name, () => busctl("status", d.name).status === 0);
      return { dir, address, env, root: "", setAttribute() { throw new Error("hw: fprintd has no sysfs attributes"); }, busctl, stop };
    }
    // umockdev-run exports UMOCKDEV_DIR (the mocked sysfs root) to its child; the child records it for setAttribute
    const run = spawn(t["umockdev-run (gcroot linux-desktop/gcroots/umockdev-bin)"], ["-d", join(dir, "hw.umockdev"), "--", "sh", "-c", 'echo "$UMOCKDEV_DIR" > "$1"; shift; exec "$@"', "sh", join(dir, "root"), daemonPath(d.exe, kind), ...d.args], {
      env: { ...env, UPOWER_CONF_FILE_NAME: join(dir, "upower.conf"), UPOWER_HISTORY_DIR: join(dir, "hist"), UPOWER_STATE_DIR: join(dir, "hist"), SYSTEMD_DEVICE_VERIFY_SYSFS: "0" },
      stdio: "ignore",
    });
    children.push(run);
    await until(d.name, () => busctl("status", d.name).status === 0);
    const root = readFileSync(join(dir, "root"), "utf8").trim();
    const setAttribute = (device, attribute, value) => {
      const find = (p) => {
        for (const e of readdirSync(p, { withFileTypes: true })) {
          if (e.isDirectory() && e.name === device) return join(p, e.name);
          if (e.isDirectory()) { const r = find(join(p, e.name)); if (r) return r; }
        }
        return undefined;
      };
      const path = find(join(root, "sys/devices"));
      if (path === undefined) throw new Error(`hw: no mocked device ${device}`);
      writeFileSync(join(path, attribute), String(value) + "\n");
    };
    return { dir, address, env, root, setAttribute, busctl, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

/** upowerd over `description` (default: an AC adapter and a 60 % discharging battery); waits for the DisplayDevice. */
export async function startUPower(description = powerSupplyDescription()) {
  const hw = await startHw("upower", description);
  try {
    const end = Date.now() + 20000;
    while (hw.busctl("get-property", "org.freedesktop.UPower", "/org/freedesktop/UPower/devices/DisplayDevice", "org.freedesktop.UPower.Device", "IsPresent").status !== 0) {
      if (Date.now() > end) throw new Error("hw: the DisplayDevice did not come up");
      await new Promise((r) => setTimeout(r, 50));
    }
  } catch (e) {
    await hw.stop();
    throw e;
  }
  return hw;
}

/** iio-sensor-proxy over `description` (default: an accelerometer lying upright, orientation "normal"). */
export function startSensorProxy(description = accelerometerDescription()) {
  return startHw("iio-sensor-proxy", description);
}

/** Sends one command ("SCAN id", "ERROR …") to libfprint's virtual device socket at `socket`. */
export async function virtualDeviceCommand(socket, command) {
  await new Promise((res, rej) => {
    const c = createConnection(socket, () => c.end(command + "\n", res));
    c.on("error", rej);
  });
}

/**
 * fprintd over libfprint's virtual device with one finger enrolled under `id` (five scans through fprintd-enroll, the
 * way a user does it); `scan(id)` puts a finger on the sensor.
 */
export async function startFprintd({ enroll = "alice" } = {}) {
  const hw = await startHw("fprintd", "");
  const socket = join(hw.dir, "virt.sock");
  hw.scan = (id) => virtualDeviceCommand(socket, `SCAN ${id}`);
  /** Resolves when an enrolment or a verification waits for a finger on the sensor. */
  hw.fingerNeeded = () => until("the sensor to want a finger", () => hw.busctl("get-property", "net.reactivated.Fprint",
    "/net/reactivated/Fprint/Device/0", "net.reactivated.Fprint.Device", "finger-needed").stdout.trim() === "b true");
  try {
    if (enroll !== null) {
      const cli = spawn(which("fprintd-enroll") ?? gcroot("fprintd/bin/fprintd-enroll"), [], { env: hw.env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      cli.stdout.on("data", (c) => { out += c; });
      const done = new Promise((r) => cli.on("exit", r));
      // the device (and its socket) is opened when the enrolling client claims it
      await until("the virtual device socket", () => existsSync(socket));
      await hw.fingerNeeded();
      for (let stage = 1; stage <= 5; stage++) {
        await hw.scan(enroll);
        await until(`enrolment stage ${stage}`, () => out.split("enroll-stage-passed").length > stage || out.includes("enroll-completed"));
      }
      if (await done !== 0 || !out.includes("enroll-completed")) throw new Error(`hw: fprintd-enroll failed (${out})`);
    }
  } catch (e) {
    await hw.stop();
    throw e;
  }
  return hw;
}

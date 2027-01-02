// `dbus` of lith:ffi on a real dbus-daemon that the test starts, never that of the user: the tour and the other programs of tests/dbus print what
// their .expected files have, and the example of the documentation what its comments say. Without dbus-daemon these are reported as not run.
// The types of calls, and that a program without `dbus` has nothing of it, are checked everywhere.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// @requires-archives
import { buildProgram, runProgram } from "./support/build-program.mjs";
import { runLith } from "./support/lith.mjs";
import { startBus } from "../../../tools/platform-env/bus.mjs";

const LITH = resolve(import.meta.dirname, "../../..");
const DBUS = join(LITH, "tests/dbus");
const skip = spawnSync("dbus-daemon", ["--version"]).status === 0 ? false : "requires dbus-daemon";
const expected = name => readFileSync(join(DBUS, name + ".expected"), "utf8");

describe("dbus of lith:ffi", () => {
  let dir, busDir, bus;
  before(async () => {
    dir = mkdtempDisposableSync(join(LITH, "lith-e2e-dbus-"));
    writeFileSync(join(dir.path, "package.json"), JSON.stringify({ name: "dbus-test", type: "module" }));
    writeFileSync(join(dir.path, "tsconfig.json"), JSON.stringify({ extends: join(LITH, "packages/tsconfig/tsconfig.json"), compilerOptions: { lib: ["esnext", "lith.web", "lith", "lith.ffi"] } }));
    for (const file of ["tour.ts", "cases.ts", "battery.ts", "upower.gen.ts"]) copyFileSync(join(DBUS, file), join(dir.path, file));
    busDir = mkdtempDisposableSync(join(tmpdir(), "bus-")); // not below the checkout: the path of a socket has a short limit
    if (!skip) bus = await startBus("dbus-daemon", busDir.path);
  });
  after(async () => {
    if (bus?.child.exitCode === null && bus.child.kill()) await once(bus.child, "exit");
    busDir?.[Symbol.dispose]();
    dir?.[Symbol.dispose]();
  });
  const build = (name, ...options) => {
    const exe = join(dir.path, name + options.join(""));
    buildProgram([join(dir.path, name + ".ts"), "-o", exe, ...options], { cwd: dir.path });
    return exe;
  };
  const env = address => ({ ...process.env, DBUS_SESSION_BUS_ADDRESS: address });

  for (const mode of [[], ["--release"]]) it(["the tour", ...mode].join(" "), { skip }, () => {
    assert.equal(runProgram(build("tour", ...mode), [], { env: env(bus.address) }), expected("tour"));
  });

  it("values, names, what is released, and how things end", { skip }, () => {
    assert.equal(runProgram(build("cases"), [], { env: env(bus.address) }), expected("cases"));
  });

  it("the classes that bindgen writes for UPower", { skip }, async () => {
    const xml = join(LITH, "packages/device/bindgen/linux/org.freedesktop.UPower.Device.xml");
    const { code, output } = await runLith(["bindgen", "dbus", xml, "--roots", "org.freedesktop.UPower.Device,Properties", "-o", dir.path, "--name", "again.gen.ts"]);
    assert.equal(code, 0, output);
    assert.equal(readFileSync(join(dir.path, "again.gen.ts"), "utf8"), readFileSync(join(DBUS, "upower.gen.ts"), "utf8"), "tests/dbus/upower.gen.ts is not what the generator writes");
    assert.equal(runProgram(build("battery"), [], { env: env(bus.address) }), expected("battery"));
  });

  it("the bus itself goes away", { skip }, async () => {
    using own = mkdtempDisposableSync(join(tmpdir(), "bus-"));
    const { child: daemon, address } = await startBus("dbus-daemon", own.path);
    const program = spawn(build("cases"), { env: { ...env(address), CASE: "restart" }, stdio: ["ignore", "pipe", "inherit"], timeout: 60_000 });
    let text = "";
    program.stdout.setEncoding("utf8").on("data", part => {
      text += part;
      if (text === "ready\n") daemon.kill("SIGKILL");
    });
    const [code] = await once(program, "close");
    daemon.kill();
    assert.equal(text.replaceAll(own.path, "<dir>"), expected("restart"));
    assert.equal(code, 0);
  });

  it("the example of the documentation", { skip }, () => {
    const document = readFileSync(join(LITH, "docs/toolchain/ffi-and-bindgen.md"), "utf8");
    const example = /^## `lith:ffi`: D-Bus$[^]*?^```ts\n([^]*?)^```$/m.exec(document)[1];
    writeFileSync(join(dir.path, "example.ts"), example);
    const said = [...example.matchAll(/console\.log\(.*\); \/\/ (.*)$/gm)].map(m => m[1] + "\n").join("");
    assert.equal(runProgram(build("example"), [], { env: env(bus.address) }), said);
  });

  it("method timeout overrides the connection timeout", { skip }, () => {
    writeFileSync(join(dir.path, "timeouts.ts"), `import { dbus } from "lith:ffi";
async function main() {
  using server = await dbus.session();
  using _svc = server.export("/t", "a.Timeout", {
    methods: {
      Hang: { arguments: [], return: "", call: () => new Promise<void>(() => {}) },
      Slow: { arguments: [], return: "s", call: () => new Promise<string>(r => setTimeout(() => r("ok"), 250)) },
    },
  });
  using unlimited = await dbus.session();
  const u = unlimited.object(server.uniqueName, "/t").interface("a.Timeout");
  try { await u.method("Hang", { arguments: [], return: "", timeout: 150 })(); }
  catch (e) { console.log("hang", e instanceof dbus.DBusError ? e.name : String(e)); }
  using tight = await dbus.session({ timeout: 100 });
  const t = tight.object(server.uniqueName, "/t").interface("a.Timeout");
  try { await t.method("Slow", { arguments: [], return: "s" })(); }
  catch (e) { console.log("tight", e instanceof dbus.DBusError ? e.name : String(e)); }
  console.log("override", await t.method("Slow", { arguments: [], return: "s", timeout: 2000 })());
  try { u.method("Hang", { arguments: [], return: "", timeout: 0 }); }
  catch (e) { console.log("zero", e instanceof RangeError); }
}
await main();
`);
    assert.equal(
      runProgram(build("timeouts"), [], { env: env(bus.address) }),
      "hang org.freedesktop.DBus.Error.NoReply\ntight org.freedesktop.DBus.Error.NoReply\noverride ok\nzero true\n",
    );
  });

  it("the types follow from the signatures", async () => {
    // each marked line is an error, and no other is
    const source = `import { dbus } from "lith:ffi";
export async function f(bus: dbus.Bus, i: dbus.RemoteInterface): Promise<void> {
  const count: number = await i.get("N", "u");
  const big: bigint = await i.get("N", "t");
  const map: Map<string, dbus.Variant> = await i.get("N", "a{sv}");
  const deep: [string, Uint8Array, boolean[][]][] = await i.get("N", "a(sayaab)");
  const none: void = await i.method("M", { arguments: [], return: "" })();
  const [text, file]: [string, dbus.FileDescriptor] = await i.method("M", { arguments: ["x", "aas"], return: "sh" })(5, [["a"]]);
  await i.get("N", "u") satisfies string; // error
  await i.get("N", "z") satisfies never;
  await i.set("N", "u", "5"); // error
  await i.method("M", { arguments: ["i"], return: "" })("5"); // error
  await i.method("M", { arguments: ["i"], return: "" })(); // error
  for await (const [first] of i.signal("S", "sd")) first satisfies number; // error
  dbus.variant("u", "x"); // error
  const own = bus.export("/", "a.b", {
    methods: { M: { arguments: ["i", "s"], return: "ss", call(a, b) { return [a.toFixed(), b]; } } },
    properties: { P: { type: "d", value: 1, write(value) { value.toFixed(); } } },
    signals: { S: "sd" },
  });
  own.emit("S", "x", 1);
  own.emit("S", 1, 1); // error
  own.emit("T"); // error
  own.set("P", "1"); // error
  bus.export("/", "a.b", { methods: { M: { arguments: ["i"], return: "s", call(a) { return a; } } } }); // error
  bus.export("/", "a.b", { properties: { P: { type: "s", value: 1 } } }); // error
  console.log(count, big, map, deep, none, text, file);
}
`;
    writeFileSync(join(dir.path, "types.ts"), source);
    const { output } = await runLith(["check", join(dir.path, "types.ts")], { cwd: dir.path });
    const wanted = source.split("\n").flatMap((line, i) => line.endsWith("// error") ? [i + 1] : []);
    assert.deepEqual([...new Set([...output.matchAll(/types\.ts:(\d+):\d+: error/g)].map(m => Number(m[1])))], wanted, output);
    assert.doesNotMatch(output, /No overload|never'/, "an error names the call that was meant");
  });

  it("a program that only calls C functions has nothing of it", () => {
    const names = program => {
      writeFileSync(join(dir.path, "small.ts"), program);
      return readFileSync(build("small", "--release"), "latin1").includes("org.freedesktop.DBus");
    };
    const c = `import { dlopen } from "lith:ffi";\nconsole.log(dlopen("libc.so.6", { getpid: { arguments: [], return: "int32" } }).functions.getpid());\n`;
    assert.equal(names(c), false);
    assert.equal(names(c + `import { dbus } from "lith:ffi";\ndbus.session().catch(() => {});\n`), true);
  });
});

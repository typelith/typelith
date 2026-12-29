import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLinuxProgram, Session, find, missing, until } from "../../../tests/linux-env/harness.mjs";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";

const DAEMON = find("dbus-daemon");
const skip = missing([
  ["dbus-daemon", DAEMON, "put it on PATH"],
  ["busctl", find("busctl"), "systemd"],
]);

for (const mode of ["dev", "release"]) {
  test(`a second process forwards arguments to the primary (${mode})`, { skip }, async () => {
    const built = await buildLinuxProgram({ pkg: resolve(import.meta.dirname, ".."), main: "test/linux/instance.ts", mode });
    const s = new Session();
    try {
      assert.equal(built.status, 0, built.messages.join(""));
      await s.startBus(DAEMON);
      s.env.FLATPAK_ID = "org.lapis.TestInstance";
      const first = spawn(built.exe, [], { env: s.env, stdio: ["ignore", "pipe", "inherit"], timeout: 15000 });
      s.children.push(first);
      const done = once(first, "close");
      let output = "";
      first.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
      await s.waitName(s.env.FLATPAK_ID, 5000);
      const second = s.run(built.exe);
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout.trim(), "secondary");
      assert.equal((await done)[0], 0);
      assert.deepEqual(JSON.parse(output), { args: ["--example", "a b", "猫"] });
    } finally { await s.stop(); built.cleanup(); }
  });
}

test("the primary instance keeps its role when the session bus is restarted", { skip }, async () => {
  const built = await buildLinuxProgram({ pkg: resolve(import.meta.dirname, ".."), main: "test/linux/instance.ts", mode: "dev" });
  const s = new Session();
  try {
    assert.equal(built.status, 0, built.messages.join(""));
    await s.startBus(DAEMON);
    s.env.FLATPAK_ID = "org.lapis.TestInstance";
    const first = spawn(built.exe, [], { env: s.env, stdio: ["ignore", "pipe", "inherit"], timeout: 40000 });
    s.children.push(first);
    const done = once(first, "close");
    let output = "";
    first.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    await s.waitName(s.env.FLATPAK_ID, 5000);
    await s.stopBus();
    await s.startBus(DAEMON);
    await s.waitName(s.env.FLATPAK_ID, 15000);
    const second = s.run(built.exe);
    assert.equal(second.stdout.trim(), "secondary", second.stderr);
    assert.equal((await done)[0], 0);
    assert.deepEqual(JSON.parse(output), { args: ["--example", "a b", "猫"] });
  } finally { await s.stop(); built.cleanup(); }
});

test("the links and files of a launch reach deepLinks() and openItems(), also when the program runs already", { skip }, async () => {
  const built = await buildLinuxProgram({ pkg: resolve(import.meta.dirname, ".."), main: "test/linux/launches.ts", mode: "dev" });
  const s = new Session();
  try {
    assert.equal(built.status, 0, built.messages.join(""));
    await s.startBus(DAEMON);
    s.env.FLATPAK_ID = "org.lapis.TestLaunches";
    writeFileSync(join(s.work, "a b.txt"), "one");
    writeFileSync(join(s.work, "home/later.txt"), "two");
    const first = spawn(built.exe, ["open", "gone.txt", "myapp:cold", pathToFileURL(join(s.work, "a b.txt")).href], { env: s.env, stdio: ["ignore", "pipe", "inherit"], timeout: 30000 });
    s.children.push(first);
    const done = once(first, "close");
    let output = "";
    first.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    await until(() => `the first launch: ${output}`, () => output.includes("ready\n") || first.exitCode !== null);
    const second = spawnSync(built.exe, ["later.txt", "mailto:x@y"], { env: s.env, cwd: join(s.work, "home"), encoding: "utf8", timeout: 20000 });
    assert.equal(second.stdout, "secondary\n", second.stderr);
    assert.equal((await done)[0], 0);
    assert.equal(output, "cold myapp:cold\ncold a b.txt=one\nready\nlater mailto:x@y mailto:x@y\nlater later.txt=two\n");
  } finally { await s.stop(); built.cleanup(); }
});

// @requires-archives
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { build, mac, privateHome, run } from "./macos/harness.mjs";

test("the app host in a private home, bare and bundled, exits after releasing all leases", mac, () => {
  const dir = mkdtempSync(join(tmpdir(), "app-"));
  try {
    const exe = build(dir, resolve(import.meta.dirname, "macos/app-main.ts"));
    const env = { ...privateHome(dir), TMPDIR: dir + "/tmp/" };
    mkdirSync(env.TMPDIR);
    const lines = run(exe, env);
    const paths = { data: join(dir, "Library/Application Support/probe"), cache: join(dir, "Library/Caches/probe"), temp: join(dir, "tmp/probe") };
    assert.equal(lines[0], "info null bare");
    assert.deepEqual(JSON.parse(lines[1]), paths);
    assert.deepEqual(JSON.parse(lines[2].slice(7)), paths);
    for (const path of Object.values(paths)) assert.equal(statSync(path).mode & 0o777, 0o700);
    assert.deepEqual(lines.slice(3), ["url UNSUPPORTED_OPTION", "settings UNSUPPORTED_OS", "review UNSUPPORTED_OS",
      "login unsupported unsupported unsupported", "args UNSUPPORTED_OPTION UNSUPPORTED_OPTION",
      "badge UNSUPPORTED_OPTION UNSUPPORTED_OPTION", "missing UNSUPPORTED_OPTION", "source UNSUPPORTED_OPTION",
      "locale true true boolean true", "aborted true true",
      "consumers UNSUPPORTED_OPTION UNSUPPORTED_OPTION", "feeds true true true true"]);
    const contents = join(dir, "Probe.app/Contents");
    mkdirSync(join(contents, "MacOS"), { recursive: true });
    const inBundle = join(contents, "MacOS/probe");
    copyFileSync(exe, inBundle);
    writeFileSync(join(contents, "Info.plist"), `<plist version="1.0"><dict>
      <key>CFBundleExecutable</key><string>probe</string><key>CFBundlePackageType</key><string>APPL</string>
      <key>CFBundleIdentifier</key><string>org.lapis.test.probe</string><key>LSUIElement</key><true/>
    </dict></plist>`);
    assert.deepEqual(run(inBundle, env, ["info"]), ["info org.lapis.test.probe bundle", "review UNSUPPORTED_OS"]);
    assert.deepEqual(run(inBundle, { ...env, APP_SANDBOX_CONTAINER_ID: "org.lapis.test.probe" }, ["info"]),
      ["info org.lapis.test.probe sandbox", "review UNSUPPORTED_OS"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function withPrimary(exe, env, args, launch) {
  const first = spawn(exe, args, { cwd: env.TMPDIR, env, timeout: 30000 });
  const done = once(first, "close");
  let stdout = "", stderr = "";
  const ready = Promise.withResolvers();
  first.stdout.setEncoding("utf8").on("data", chunk => {
    stdout += chunk;
    if (stdout.includes("ready\n")) ready.resolve();
  });
  first.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  try {
    await Promise.race([ready.promise, done]);
    assert.match(stdout, /ready\n/, stderr);
    launch();
    assert.equal((await done)[0], 0, stderr);
    return stdout;
  } finally {
    if (first.exitCode === null && first.signalCode === null) first.kill();
    await done;
  }
}

test("a second process delivers explicit and default arguments and the scope can be reacquired", mac, async () => {
  const dir = mkdtempSync(join(tmpdir(), "i-"));
  try {
    const exe = build(dir, resolve(import.meta.dirname, "macos/instance.ts"));
    const env = { ...privateHome(dir), TEST_SCOPE: crypto.randomUUID() };
    const endpoint = join(dir, "Library/Caches/.lapis");
    mkdirSync(endpoint, { recursive: true });
    chmodSync(endpoint, 0o755);
    assert.deepEqual(run(exe, env, ["refuse"]), ["PERMISSION_DENIED"]);
    rmSync(endpoint, { recursive: true });
    const longHome = join(dir, "x".repeat(104));
    mkdirSync(longHome);
    assert.deepEqual(run(exe, { ...env, HOME: longHome, CFFIXED_USER_HOME: longHome }, ["refuse"]), ["TOO_LARGE"]);
    const stdout = await withPrimary(exe, env, [], () => {
      assert.equal(statSync(endpoint).mode & 0o777, 0o700);
      const sockets = readdirSync(endpoint, { withFileTypes: true }).filter(entry => entry.isSocket());
      assert.equal(sockets.length, 1);
      assert.match(sockets[0].name, /^[0-9a-f]{16}$/);
      assert.ok(statSync(join(endpoint, sockets[0].name + ".lock")).isFile());
      assert.deepEqual(run(exe, { ...env, TMPDIR: longHome }, ["explicit"]), ["secondary"]);
      assert.deepEqual(run(exe, env, ["--example", "猫"]), ["secondary"]);
    });
    assert.equal(readdirSync(endpoint, { withFileTypes: true }).some(entry => entry.isSocket()), false);
    assert.deepEqual(stdout.trim().split("\n"), ["ready", '{"args":["","a b","猫"]}', '{"args":["--example","猫"]}', "TOO_LARGE", "closed true true"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the desktop, login item and App Store interactions in test/macos/manual.ts", {
  skip: mac.skip || "NOT RUN: macOS app interactions require a person at the desktop",
});

const target = (process.arch === "arm64" ? "arm64" : "x86_64") + "-apple-macosx14.0";

test("the Swift observers receive in-process notifications only until released", mac, () => {
  const dir = mkdtempSync(join(tmpdir(), "observer-"));
  try {
    const exe = join(dir, "observers");
    const compiled = spawnSync("xcrun", ["swiftc", "-target", target, "-swift-version", "5",
      resolve(import.meta.dirname, "../bindgen/darwin/AppServices.swift"),
      resolve(import.meta.dirname, "macos/observers.swift"), "-o", exe], { encoding: "utf8", timeout: 30000 });
    assert.equal(compiled.status, 0, compiled.stderr);
    run(exe, privateHome(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the application delegate queues GetURL and grouped openURLs before the first reader", mac, () => {
  const dir = mkdtempSync(join(tmpdir(), "delegate-"));
  try {
    const exe = join(dir, "events");
    const compiled = spawnSync("xcrun", ["clang", "-target", target, "-fobjc-arc", "-fblocks", "-std=c11", "-DLITH_LAPIS",
      resolve(import.meta.dirname, "../../../crates/lapis-host/native/launcher_test.m"),
      resolve(import.meta.dirname, "../../../crates/lith-core/main_thread.m"),
      "-framework", "AppKit", "-framework", "CoreFoundation", "-o", exe], { encoding: "utf8", timeout: 30000 });
    assert.equal(compiled.status, 0, compiled.stderr);
    run(exe, privateHome(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the first and later launches deliver links and readable files in the sender's directory", mac, async () => {
  const dir = mkdtempSync(join(tmpdir(), "a-"));
  try {
    const exe = build(dir, resolve(import.meta.dirname, "linux/launches.ts"));
    const env = privateHome(dir);
    const cwd = join(dir, "other");
    mkdirSync(cwd);
    writeFileSync(join(dir, "a b.txt"), "one");
    writeFileSync(join(cwd, "later.txt"), "two");
    const stdout = await withPrimary(exe, env, ["example:cold", "a b.txt"], () => {
      const second = spawnSync(exe, ["later.txt", "example:live"], { cwd, env, timeout: 15000, encoding: "utf8" });
      assert.equal(second.status, 0, second.stderr);
      assert.equal(second.stdout, "secondary\n");
    });
    assert.equal(stdout, "cold example:cold\ncold a b.txt=one\nready\nlater example:live example:live\nlater later.txt=two\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the manual desktop program builds with the window host", mac, () => {
  const dir = mkdtempSync(join(tmpdir(), "desktop-"));
  try {
    assert.ok(statSync(build(dir, resolve(import.meta.dirname, "macos/manual.ts"))).isFile());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

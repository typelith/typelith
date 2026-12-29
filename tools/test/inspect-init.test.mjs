import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { nativeLith } from "../lib/native-lith.mjs";
import { launchPlan } from "../inspector/inspect-launch.mjs";

test("lith init writes a direct attach config and preserves existing JSONC", t => {
  const dir = mkdtempSync(join(tmpdir(), "lith init-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const init = () => spawnSync(nativeLith(), ["init", dir], { encoding: "utf8" });
  const first = init();
  assert.equal(first.status, 0, first.stderr);
  const path = join(dir, ".vscode/launch.json");
  const { configurations: [config] } = JSON.parse(readFileSync(path));
  assert.equal(config.type, "pwa-node");
  assert.equal(config.request, "attach");
  assert.equal(config.address, "127.0.0.1");
  assert.equal(config.port, 9229);
  assert.equal(config.autoAttachChildProcesses, false);
  writeFileSync(path, "// user settings\n{}");
  const again = init();
  assert.equal(again.status, 1);
  assert.match(again.stderr, /Already exists .*launch\.json/);
  assert.equal(readFileSync(path, "utf8"), "// user settings\n{}");
});

test("device launch preserves the gateway endpoint and device selection", () => {
  const launch = (platform, port, device = "A-B") => launchPlan(platform, device, platform === "android" ? "/tmp/app" : "dev.app",
    { LITH_DEV_ENDPOINT: "tcp://192.0.2.7:" + port, LITH_DEV_KEY: "ab".repeat(32), LITH_DEV_HOT: "0" });
  assert.equal(launch("android", "9229").input.split("\n")[0], "tcp://192.0.2.7:9229");
  assert.equal(launch("ios", "9333").env.DEVICECTL_CHILD_LITH_DEV_ENDPOINT, "tcp://192.0.2.7:9333");
  assert.deepEqual(launch("android", "1", "abc").command.slice(0, 3), ["adb", "-s", "abc"]);
  for (const port of ["0", "01", "-1", "65536", "1:2", "x"]) assert.throws(() => launch("ios", port));
  assert.throws(() => launch("android", "9229", "-a"));
  assert.throws(() => launch("other", "9229"));
});

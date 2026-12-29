import { test } from "node:test";
import assert from "node:assert/strict";
import { launchPlan } from "./inspect-launch.mjs";

const dev = { LITH_DEV_KEY: "ab".repeat(32), LITH_DEV_ENDPOINT: "tcp://127.0.0.1:9001", LITH_DEV_HOT: "1" };
test("Apple launchers inject only the session environment using their child prefix", () => {
  for (const [platform, prefix, command, endpoint] of [
    ["ios-sim", "SIMCTL_CHILD_", ["simctl", "launch", "--console"], dev.LITH_DEV_ENDPOINT],
    ["ios", "DEVICECTL_CHILD_", ["devicectl", "device", "process", "launch", "--console", "--device"], "tcp://192.0.2.7:9001"],
  ]) {
    const env = { ...dev, LITH_DEV_ENDPOINT: endpoint };
    const plan = launchPlan(platform, "A-B", "dev.app", { ...env, OTHER: "private" });
    assert.deepEqual(plan.command, ["xcrun", ...command, "A-B", "dev.app"]);
    assert.deepEqual(plan.env, Object.fromEntries(Object.entries(env).map(([k, v]) => [prefix + k, v])));
  }
});

test("Android connects directly and receives private session data via stdin", () => {
  assert.throws(() => launchPlan("android", "serial", "/data/local/tmp/lith", dev), /reachable/);
  const endpoint = "tcp://192.0.2.7:9001";
  const plan = launchPlan("android", "serial", "/data/local/tmp/lith", { ...dev, LITH_DEV_ENDPOINT: endpoint });
  assert.equal(plan.setup, undefined);
  assert.equal(plan.cleanup, undefined);
  assert.deepEqual(plan.command.slice(0, -1), ["adb", "-s", "serial", "shell", "-T"]);
  assert.match(plan.command.at(-1), /exec \/data\/local\/tmp\/lith$/);
  assert.ok(!plan.command.join(" ").includes(dev.LITH_DEV_KEY));
  assert.equal(plan.input, endpoint + "\n" + dev.LITH_DEV_KEY + "\n1\n");
  const lan = launchPlan("android", "serial", "/tmp/bin", { ...dev, LITH_DEV_ENDPOINT: "tcp://[2001:db8::1]:9001" });
  assert.equal(lan.setup, undefined);
  assert.equal(lan.cleanup, undefined);
});

test("reject missing authentication, invalid destinations and remote shell syntax", () => {
  assert.throws(() => launchPlan("ios", "serial", "dev.app", dev));
  assert.throws(() => launchPlan("ios-sim", "booted", "dev.app", { ...dev, LITH_DEV_KEY: "" }));
  assert.throws(() => launchPlan("ios-sim", "booted", "dev.app", { ...dev, LITH_DEV_ENDPOINT: "tcp://127.0.0.1:0" }));
  assert.throws(() => launchPlan("android", "-a", "/tmp/bin", dev));
  assert.throws(() => launchPlan("android", "serial", "/tmp/bin;exit", dev));
});

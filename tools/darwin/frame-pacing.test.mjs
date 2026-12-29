import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { buildEnvironment, firstPresentation, pacing } from "./frame-pacing.mjs";

test("120 Hz presentation intervals", () => {
  const row = pacing(Array.from({ length: 601 }, (_, i) => 900 + i / 120));
  assert.equal(row.hz, 120);
  assert.equal(row.n, 600);
  assert.equal(row.missed, 0);
  assert.deepEqual(row.histogram, { 8: 600 });
});

test("multiple missed refreshes and nearest-rank percentiles", () => {
  const row = pacing([...Array.from({ length: 19 }, (_, i) => i / 120), 20 / 120, 23 / 120]);
  assert.equal(row.missed, 3);
  assert.equal(Math.round(row.p50), 8);
  assert.equal(Math.round(row.p95), 17);
  assert.equal(Math.round(row.max), 25);
});

test("no samples and duplicate timestamps cannot pass", () => {
  for (const times of [[], [1], [1, 1]]) assert.throws(() => pacing(times));
});

test("reload waits for the first presented frame carrying the new pixel", () => {
  const frames = [{ red: 32, t: 9, epoch: 100 }, { red: 42, t: 0, epoch: 105 }];
  assert.equal(firstPresentation(frames, 42), undefined);
  frames.push({ red: 42, t: 9.01, epoch: 110 }, { red: 42, t: 9.02, epoch: 120 });
  assert.equal(firstPresentation(frames, 42), 110);
});

test("the packaged toolchain owns the runtime, even from a developer shell", () => {
  const parent = { LITH_HOME: "/old", LITH_LIBLITH_A: "/old/archive", PATH: "/bin", TZ: "local" };
  assert.deepEqual(buildEnvironment(parent, "/scratch"), { PATH: "/bin", TZ: "UTC", CARGO_TARGET_DIR: resolve("/scratch") });
  assert.equal(parent.LITH_HOME, "/old");
});

test("only probe builds request lapis-host probes for every archive flavor", async () => {
  const { archiveFeatures } = await import("../build/liblith-cas.mjs");
  for (const flavor of ["plain", "hot", "inspect"]) {
    const normal = flavor === "inspect" ? "superset,inspect" : "superset";
    assert.equal(archiveFeatures(flavor), normal);
    assert.equal(archiveFeatures(flavor, true), normal + ",test-probes");
  }
});

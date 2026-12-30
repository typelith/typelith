import assert from "node:assert/strict";
import test from "node:test";
import { PlatformError } from "@lapisui/capability-types";
import { jobOptions, taskEntry, validId } from "../src/host/android-map.ts";

const unsupported = error => error instanceof PlatformError && error.code === "UNSUPPORTED_OPTION";

test("Android job arguments preserve milliseconds and JobInfo network types", () => {
  assert.deepEqual(jobOptions(), { delay: 0n, period: 0n, network: 0, charging: false, media: false });
  assert.equal(jobOptions({ earliestStartMs: 0.2 }).delay, 1n);
  assert.deepEqual(jobOptions({ everyMs: 900_000, charging: true, network: "any" }),
    { delay: 0n, period: 900_000n, network: 1, charging: true, media: false });
  assert.deepEqual(jobOptions({ earliestStartMs: 3_000_000_000, network: "unmetered", newMedia: true }),
    { delay: 3_000_000_000n, period: 0n, network: 2, charging: false, media: true });
  for (const id of ["", undefined, 1]) assert.throws(() => validId(id), unsupported);
  for (const options of [
    { earliestStartMs: -1 }, { earliestStartMs: NaN }, { earliestStartMs: Infinity },
    { everyMs: 0 }, { everyMs: 899999 }, { everyMs: NaN }, { everyMs: Infinity },
    { everyMs: 900000, earliestStartMs: 0 }, { everyMs: 900000, newMedia: true },
    { network: "wifi" }, { charging: 1 }, { newMedia: "true" },
  ]) assert.throws(() => jobOptions(options), unsupported);
});

test("task modules prefer default and accept a sole named function", async () => {
  const named = async context => context.id;
  const main = async () => "main";
  assert.equal(await taskEntry({ named, version: 1 })({ id: "task" }), "task");
  assert.equal(taskEntry({ default: main, named }), main);
  for (const module of [{}, { named, main }, { default: 1, named }]) assert.throws(() => taskEntry(module), unsupported);
});

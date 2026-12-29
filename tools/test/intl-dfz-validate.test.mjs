// The Intl differential run must fail (exit 2 in run.mjs) whenever its outputs are not comparable: no zero-sample false green.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { KNOWN_APIS, validate } from "../intl-dfz/validate.mjs";

const KNOWN = ["a.x", "a.y", "b"];
const line = (api, n, res = "r") => `${api} ${n} en ${JSON.stringify({ n })} => ${JSON.stringify(res)}`;
const out = (rows) => rows.join("\n") + `\n# total ${rows.length}\n`;
const good = out([line("a.x", 0), line("a.x", 1), line("a.y", 0), line("b", 0)]);
const check = (n, l, only = "") => validate(n, l, only, KNOWN).problems;

test("a complete, identical run is comparable", () => {
  assert.deepEqual(check(good, good), []);
  assert.deepEqual(check(good, good, "a"), []);
});

test("an empty run, or an --only that matches nothing, is not comparable (was exit 0 with TOTAL 0)", () => {
  const empty = "# total 0\n";
  assert.ok(check(empty, empty).some((p) => p.includes("0 samples")));
  assert.ok(check(good, good, "zzz-nosuch").some((p) => p.includes("--only zzz-nosuch: no sample matches")));
  assert.ok(check("", "").length > 0);
});

test("an API with no samples on either side fails, even when the others are fine", () => {
  const noB = out([line("a.x", 0), line("a.y", 0)]);
  assert.ok(check(noB, good).some((p) => p.includes("node: API b has 0 samples")));
  assert.ok(check(good, noB).some((p) => p.includes("lith: API b has 0 samples")));
  assert.ok(check(good, noB, "b").some((p) => p.includes("lith: API b has 0 samples")));
});

test("truncated, duplicate, unparsed and unknown-API output fails", () => {
  assert.ok(check(good, good.replace(/# total \d+\n/, "")).some((p) => p.includes("no \"# total")));
  assert.ok(check(good, good.replace("# total 4", "# total 9")).some((p) => p.includes("trailer says 9")));
  assert.ok(check(good, good + line("b", 0) + "\n").some((p) => p.includes("duplicate sample key b 0")));
  assert.ok(check(good, good + "garbage line\n").some((p) => p.includes("does not parse")));
  assert.ok(check(good + line("zzz", 0) + "\n", good).some((p) => p.includes("not in KNOWN_APIS")));
});

test("node and lith must agree on the exact key set", () => {
  const fewer = out([line("a.x", 0), line("a.y", 0), line("b", 0)]);
  assert.ok(check(good, fewer).some((p) => p.includes("exist in node but not in lith")));
  assert.ok(check(fewer, good).some((p) => p.includes("exist in lith but not in node")));
});

test("KNOWN_APIS lists exactly the families gen.ts emits, each with samples", async () => {
  const { spawnSync } = await import("node:child_process");
  const gen = fileURLToPath(new URL("../intl-dfz/gen.ts", import.meta.url));
  const r = spawnSync(process.execPath, ["--no-warnings", gen], { encoding: "utf8", maxBuffer: 1 << 28 });
  assert.equal(r.status, 0, r.stderr);
  const v = validate(r.stdout, r.stdout, "");
  assert.deepEqual(v.problems, []);
  assert.deepEqual([...new Set([...v.N.values()].map((x) => x.api))].sort(), [...KNOWN_APIS].sort());
});

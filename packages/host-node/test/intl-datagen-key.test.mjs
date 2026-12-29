// The Intl data generator is located in the shared cache by a source key. The key must follow the generator's own inputs
// (its crate and its dependency closure in Cargo.lock), not the whole lockfile: an unrelated lock change or a block reorder
// by cargo made every cached generator miss, and programs were then linked without Intl data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { datagenLockClosure } from "../src/intl-datagen.mjs";

const pkg = (name, version, deps = []) => `[[package]]\nname = "${name}"\nversion = "${version}"\n${deps.length ? `dependencies = [\n${deps.map((d) => ` "${d}",\n`).join("")}]\n` : ""}\n`;
const lock = (...blocks) => `version = 4\n\n${blocks.join("")}`;

test("closure follows dependencies, with versions, and ignores unrelated packages", () => {
  const a = lock(
    pkg("lith-intl-datagen", "0.1.0", ["icu", "dup 2.0.0"]),
    pkg("icu", "2.4.0", ["dup 1.0.0"]),
    pkg("dup", "1.0.0"),
    pkg("dup", "2.0.0"),
    pkg("lith-net", "0.1.0", ["ring"]),
    pkg("ring", "0.17.0"),
  );
  const closure = datagenLockClosure(a);
  assert.equal(closure.length, 4);
  assert.ok(!closure.some((t) => t.includes('"ring"') || t.includes("lith-net")));
});

test("closure is independent of block order and of unrelated changes", () => {
  const base = [pkg("lith-intl-datagen", "0.1.0", ["icu"]), pkg("icu", "2.4.0"), pkg("lith-inspector", "0.1.0")];
  const reordered = [base[0], base[2], base[1]];
  assert.deepEqual(datagenLockClosure(lock(...base)), datagenLockClosure(lock(...reordered)));
  assert.deepEqual(datagenLockClosure(lock(...base)), datagenLockClosure(lock(...base, pkg("ring", "0.17.0"))));
  assert.notDeepEqual(datagenLockClosure(lock(...base)), datagenLockClosure(lock(pkg("lith-intl-datagen", "0.1.0", ["icu"]), pkg("icu", "2.5.0"))));
});

test("the real Cargo.lock has a non-trivial closure that excludes platform crates", () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const closure = datagenLockClosure(readFileSync(join(root, "Cargo.lock"), "utf8"));
  assert.ok(closure.length > 20);
  assert.ok(!closure.some((t) => /^name = "lith-(net|inspector|runtime)"/m.test(t)));
});

test("Cargo.lock CRLF checkout has the same generator cache key", () => {
  const text = lock(pkg("lith-intl-datagen", "1", ["icu"]), pkg("icu", "2"));
  assert.deepEqual(datagenLockClosure(text.replaceAll("\n", "\r\n")), datagenLockClosure(text));
});

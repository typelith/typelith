// After a change of the ABI the compiler is built once with its macros compiled in, by a compiler that need not have the change. Every
// compiler has to accept the module that does it, or the next change of the ABI cannot be built. The rest of that compiler is what every build
// compiles, and `lith-native.mjs next-abi` builds and runs all of it.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { selfhostProject } from "../../../tools/build/selfhost-project.mjs";
import { runLith } from "./support/lith.mjs";

const root = join(import.meta.dirname, "../../..");

test("this compiler accepts macros that are built into a compiler", async t => {
  const project = selfhostProject(root, dirname(dirname(nativeLith())), true), config = join(project, "tsconfig.json");
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), files: [join(root, "packages/host-native/src/own-macros-stage1.ts")] }));
  const r = await runLith(["check", "--project", config]);
  assert.equal(r.code, 0, r.output);
});

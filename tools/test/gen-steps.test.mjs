import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { scripts } from "../gen.mjs";

test("every generation step that is a script of its own is there", () => {
  for (const [name, script] of Object.entries(scripts)) assert.ok(existsSync(new URL(`../${script}.mjs`, import.meta.url)), name);
});

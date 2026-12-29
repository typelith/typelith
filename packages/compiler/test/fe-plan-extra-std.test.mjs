import { it } from "node:test";
import assert from "node:assert/strict";
import { IncrementalPlanState } from "../src/fe/plan.ts";
import { sha256Utf8 } from "../src/hir/shared/hash.ts";

it("retains macro edges to late-admitted std modules and prunes truly removed edges", () => {
  const state = new IncrementalPlanState();
  const app = { moduleKey: "app:main.ts", sourceHash: sha256Utf8("app") };
  const std = { moduleKey: "std:src/foo.ts", sourceHash: sha256Utf8("std") };
  const cold = state.beginRound([app, std]);
  for (const spec of [app, std]) {
    cold.recordTirResult(spec.moduleKey, { newDeclHash: spec.sourceHash, externalDeps: [] });
  }
  cold.recordHirResult(app.moduleKey, { macroDeps: [std.moduleKey] });
  cold.commit();

  const warm = state.beginRound([app]);
  warm.addModules([std]);
  assert.deepEqual(warm.commit().hirDirtyModules, []);
  assert.deepEqual(state.getEntry(app.moduleKey).macroDeps, [std.moduleKey]);

  const changed = state.beginRound([app]);
  const hash = sha256Utf8("changed declaration");
  changed.addModules([{ ...std, sourceHash: hash }]);
  changed.recordTirResult(std.moduleKey, { newDeclHash: hash, externalDeps: [] });
  assert.ok(changed.commit().hirDirtyModules.includes(app.moduleKey));

  const removed = state.beginRound([app]);
  assert.deepEqual(removed.commit().hirDirtyModules, [app.moduleKey]);
  assert.deepEqual(state.getEntry(app.moduleKey).macroDeps, []);
});

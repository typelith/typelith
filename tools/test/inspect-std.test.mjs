import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectStd } from "../build/inspect-std.mjs";

test("the std copy of the inspector finds its sites in the sources and adds no line", () => {
  const std = join(import.meta.dirname, "../../packages/std");
  using dir = mkdtempDisposableSync(join(tmpdir(), "inspect-std-"));
  cpSync(join(std, "src"), join(dir.path, "src"), { recursive: true });
  inspectStd(dir.path);
  for (const [file, text] of [["fetch", "__requestId"], ["fetch-client", "Http.inspectStart("], ["eventsource", "Http.inspectEvent("]]) {
    const read = root => readFileSync(join(root, "src/web", file + ".ts"), "utf8"), before = read(std), after = read(dir.path);
    assert.ok(after.includes(text) && !before.includes(text), file);
    assert.equal(after.split("\n").length, before.split("\n").length, file);
  }
});

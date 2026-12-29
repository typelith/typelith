// The parse-time Worker URL edge (the checker references.go.patch) is only a hint for the file closure; whether `new
// Worker(new URL(…, import.meta.url))` is a module edge is decided after binding (lithIsWorkerClass). A local class
// named Worker is not the global one: no module edge, no "cannot find module" for its URL, and `import.meta` outside
// a real Worker URL is TSS1084. With the real checker.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { compileSource } from "./support/front-end.mjs";

describe("Worker URL edges after binding", () => {
  it("a local class Worker gets no module edge for its URL", async () => {
    const source = [
      "class Worker { url: URL; constructor(url: URL) { this.url = url; } }",
      'export const w = new Worker(new URL("./nonexistent.ts", import.meta.url));',
    ].join("\n");
    let diagnostics;
    try {
      await compileSource(source);
    } catch (e) {
      const m = /^frontend failed: (.*)$/s.exec(e.message);
      if (m === null) throw e;
      diagnostics = JSON.parse(m[1]);
    }
    assert.ok(diagnostics !== undefined, "a local Worker with import.meta must be rejected");
    const codes = diagnostics.map((d) => d.code);
    assert.ok(codes.includes("TSS1084"), JSON.stringify(codes));
    assert.ok(!codes.some((c) => c === "TS2307" || c === "TSS1038" || c === "TSS1087" || c === "TSS1088"), JSON.stringify(codes));
  });
});

// The real checker: a class member marked `@reflect` (lith:reflect) carries DECL_FLAG_REFLECT into the
// assembled declaration table: std's `Error.fromNative`, which lith-core finds through the Globals
// member table. Without the binary: NOT RUN.

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { compileSource } from "./support/front-end.mjs";
import { DECL_FLAG_REFLECT } from "../src/hir/tree/segment.ts";

describe("real checker: @reflect declaration flag", () => {
  it("std's Error.fromNative carries DECL_FLAG_REFLECT; members without @reflect do not", async () => {
    const out = await compileSource(
      "class C {\n  y = 2;\n  m(): number { return this.y; }\n}\n" +
        "console.log(new C().m(), new Error(\"e\").message);\n",
      ({ stdClosure: true }),
    );
    const decls = out.program.decls;
    const flagOf = (key) => {
      const d = decls.resolveAndGet(key);
      assert.ok(d !== undefined, key);
      return (d.flags & DECL_FLAG_REFLECT) !== 0;
    };
    assert.equal(flagOf("std:src/values/errors.ts#Error.@static.@\x02fromNative"), true);
    // members without @reflect (user @reflect members: Go TestLithReflectFlag; the test project's lib has no `lith`)
    assert.equal(flagOf("demo:main.ts#C.y"), false);
    assert.equal(flagOf("demo:main.ts#C.m"), false);
  });
});

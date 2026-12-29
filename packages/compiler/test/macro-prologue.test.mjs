// TirEditor.prologueConst: a module-prologue constant goes before the module's own top-level statements,
// once per content key, and passes the full verifier.
import assert from "node:assert/strict";
import { test } from "node:test";
import { segment, T } from "./support/macro-segment.mjs";

test("prologueConst: placed before the module's statements, deduplicated by key, a taken name suffixed", () => {
  const f = segment();
  const { w, b, n, s, str, declare, call, run } = f;
  declare("lib:src/ids.ts", { idOf: [n, s] });
  // the module's own top-level code reads a prologue constant the macro hoists (it must already be initialized)
  w.addRoot(b.exprStmt(str("first statement")));
  const taken = w.addBind("$I_row", n, T.BIND_CONST, w.addDecl("$I_row", "$I_row", T.DECL_GLOBAL, n));
  w.addRoot(b.varStmt(T.VAR_CONST, f.id(taken), f.num(0)));
  const site = call("lib:src/ids.ts#idOf", n, [str("x")]);
  const seen = [];
  run((ctx) => {
    const { editor } = ctx;
    const hoist = (key, name) => editor.prologueConst(key, name, () => { seen.push(key); return editor.callDef("lib:src/ids.ts#idOf", [editor.litStr(s, key)]); });
    const a = hoist("row", "$I_row"), again = hoist("row", "$I_row"), c = hoist("col", "$I_col");
    assert.equal(a, again, "the same key returns the first binding");
    assert.notEqual(a, c);
    assert.equal(ctx.reader.getBind(a).name, "$I_row$2", "a name the module already declares gets a suffix");
    const read = editor.ident(n, a, editor.internStr("$I_row$2"));
    editor.replaceSiteWith(editor.binary(n, T.BOP_ADD, read, editor.ident(n, c, editor.internStr("$I_col"))));
  }, site);
  assert.deepEqual(seen, ["row", "col"], "init runs once per key");
  const roots = Array.from({ length: w.rootCount() }, (_, i) => w.rootAt(i));
  assert.ok(w.is(roots[0], T.TK_VAR_STMT) && w.is(roots[1], T.TK_VAR_STMT), "the two constants open the module");
  assert.ok(w.is(roots[2], T.HK_EXPR_STMT), "then the module's own first statement");
});

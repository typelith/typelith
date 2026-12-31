// A JSON file exports its data as the default: one value, parsed from the text of the file when the module is evaluated, and checked to
// be what the checker took it for. No literal of the data is compiled.
import * as q from "lith:native:checker";
import { end, symbolOfDeclaration, typeOfSymbol, type Node, type Sym } from "../checker.gen.ts";
import { ASSERT_AS, HK_LIT_STR, HK_PROP, TK_CALL, TK_IDENT, TK_TYPE_ASSERT, TK_VAR_STMT, VAR_CONST } from "../../../hir/schema.ts";
import { BIND_CONST, BIND_IMPORT } from "../../../hir/shared/bind-kinds.ts";
import { DECL_GLOBAL, IMP_VALUE } from "../../../hir/tree/segment.ts";
import { TY_STRING, TY_UNKNOWN } from "../../../hir/types/type-tags.ts";
import type { Writer } from "./writer.ts";

export function jsonModule(w: Writer, file: Node): void {
  const { u } = w, { c, seg, types } = u, p = u.pos(file), str = types.prim(TY_STRING), unknown = types.prim(TY_UNKNOWN);
  const sym = symbolOfDeclaration(c, file), type = w.types.of(typeOfSymbol(c, sym));
  // `JSON.parse` of the library itself, whatever the program has of that name. Node takes a byte order mark off.
  const library = w.importRef("std:lib/lib.es5.d.ts", "JSON", IMP_VALUE, unknown), json = w.bind(0 as Sym, "JSON", unknown, BIND_IMPORT, library);
  const parse = types.func([{ typeParams: [], params: [{ name: "text", type: str, optional: false, rest: false }], result: unknown, receiver: 0 }]);
  const callee = seg.node(HK_PROP, 0, parse, seg.node(TK_IDENT, 0, unknown, json, w.str("JSON"), p), w.str("parse"), p);
  const text = seg.node(HK_LIT_STR, 0, str, w.str(q.sourceSlice(file, 0, end(file)).replace(/^\uFEFF/, "")), 0, p);
  const value = seg.node(TK_TYPE_ASSERT, 0, type, seg.call(TK_CALL, 0, unknown, callee, [text], [], p), ASSERT_AS, p);
  const ref = seg.addDecl("default", "default", DECL_GLOBAL, type, 0), bind = w.bind(sym, "default", type, BIND_CONST, ref);
  seg.addExport("default", ref, "", 0);
  seg.roots.push(seg.node(TK_VAR_STMT, VAR_CONST, 0, seg.node(TK_IDENT, 0, type, bind, w.str("default"), p), value, p));
}

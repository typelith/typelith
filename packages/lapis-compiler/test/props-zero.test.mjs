// Module-prologue ids, direct component calls, lazy props
// destructuring and typed JSX spreads, on hand-built TIR checked by the full verifier (verifyFull).
import assert from "node:assert/strict";
import { test } from "node:test";

import { macro } from "../dist/lapis-compiler/src/lith-macro.js";
import { lapis, T, commands } from "./support/lapis-segment.mjs";

const RELEASE = { dir: "", dev: false, locales: ["en"], readText: () => undefined, readAsset: () => undefined };
const DEV = { ...RELEASE, dev: true };
const VIEW = "@lapisui/core:src/dom/elements.ts#View";
const COMPONENT = "@lapisui/core:src/dom/commands.ts#component";

/** A JSX element with spreads: `items` are ["name", value] attributes or { spread: expr }. */
function element(f, key, items, children = []) {
  const { w, u, fn, imported } = f;
  const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, fn(u, u, u));
  const nodes = items.map((it) => Array.isArray(it)
    ? T.emitUnary(w, T.TK_JSX_ATTR, T.NO_TYPE, it[1], w.internStr(it[0]))
    : T.emitUnary(w, T.TK_JSX_SPREAD, T.NO_TYPE, it.spread, 0));
  return T.emitCallRecv(w, T.TK_JSX_ELEM, u, imported(key, fn(u, u)), factory, [...nodes, ...children]);
}
/** Run the macro at a node that is already in the tree (no extra root), then verify the whole segment. */
function expandIn(f, site, project, expansionId) {
  const ctx = T.createTirMacroCtx({ work: f.w, resolver: f.resolver, project, site, expansionId });
  macro(ctx);
  return ctx;
}
function verify(f) {
  const checked = T.verifyTirSeg(f.w, { typeTable: f.tt, verifyFull: true });
  assert.deepEqual(checked.diagnostics, []);
  assert.deepEqual(checked.divergences, []);
}
const optional = (name, type) => ({ name, type, flags: T.MEM_OPTIONAL });
/** The single call a component site's build closure makes: `component(id, () => Comp(props))` → props. */
function propsOf(f, reader, site) {
  const build = reader.readArrowFn(f.arg(site, 1));
  const call = reader.readReturn(reader.readBlockStmts(build.body)[0]);
  return { call, props: reader.readCallArgs(call)[0] };
}
/** The members of a literal class the macro built (DECL_FLAG_LITERAL): name → "field" | "getter". */
function literalMembers(w) {
  const out = {};
  for (let i = 0; i < w.declCount; i++) {
    const d = w.getDecl(i);
    if (d.kind === T.DECL_GETTER) out[d.name] = "getter";
    else if (d.kind === T.DECL_FIELD) out[d.name] = "field";
  }
  return out;
}

test("release hoists class literals and custom data-* names into the module prologue, once per module", () => {
  const f = lapis();
  const { w, str, jsx, run, target } = f;
  const first = jsx(VIEW, { class: str("p-4 flex"), "data-foo": str("x") });
  assert.deepEqual(run(macro, first, { project: RELEASE }).diagnostics, []);
  const second = jsx(VIEW, { class: str("p-4 flex") });
  const { reader } = run(macro, second, { project: RELEASE });
  // the two prologue constants come first, before the module's own statements (the two sites)
  const roots = Array.from({ length: w.rootCount() }, (_, i) => w.rootAt(i));
  const prologue = roots.filter((r) => w.is(r, T.TK_VAR_STMT));
  assert.equal(prologue.length, 2, "one constant per distinct literal");
  assert.deepEqual(roots.slice(0, 2), prologue);
  const inits = prologue.map((st) => reader.readVarStmt(st));
  const byTarget = new Map(inits.map((v) => [target(v.decls[0].init), v.decls[0].binding]));
  assert.ok(byTarget.has("@lapisui/core:src/host/native/session.ts#classStyle") && byTarget.has("@lapisui/core:src/dom/attr-ids.ts#attrId"));
  for (const site of [first, second]) {
    const cls = commands(f, reader, site).find((c) => c.name === "setClassStyle");
    assert.ok(cls, "a literal class is set by its prologue style id");
    assert.equal(reader.readIdent(cls.args[1]).binding, byTarget.get("@lapisui/core:src/host/native/session.ts#classStyle"));
  }
  const attr = commands(f, reader, first).find((c) => c.name === "setAttr" && w.is(c.args[0], T.TK_IDENT));
  assert.ok(attr, "a custom data-* attribute is set by its prologue id");
  assert.equal(reader.readIdent(attr.args[0]).binding, byTarget.get("@lapisui/core:src/dom/attr-ids.ts#attrId"));
});

test("dev keeps class literals and custom attribute names at the site (a prologue edit would restart)", () => {
  const f = lapis();
  const { w, str, jsx, run } = f;
  const site = jsx(VIEW, { class: str("p-4"), "data-foo": str("x") });
  const { reader, diagnostics } = run(macro, site, { project: DEV });
  assert.deepEqual(diagnostics, []);
  const names = commands(f, reader, site).map((c) => c.name);
  assert.ok(names.includes("setClass") && names.includes("attrNamed"));
  assert.equal(Array.from({ length: w.rootCount() }, (_, i) => w.rootAt(i)).filter((r) => w.is(r, T.TK_VAR_STMT)).length, 0);
});

test("a component site is a direct call with only the written keys: static data, dynamic getters", () => {
  for (const project of [RELEASE, DEV]) {
    const f = lapis();
    const { w, tt, b, n, v, fn, input, str, jsx, run, target } = f;
    const handler = b.arrowFn(fn(v), T.NO_DEF, b.block([]));
    const count = input("count", tt.internObject({ members: [{ name: "value", type: n }] }));
    const site = jsx("app:src/ui.ts#Card", { label: str("Wi-Fi"), value: b.prop(n, count, w.internStr("value")), onPick: handler }, [str("hi")]);
    const { reader, diagnostics } = run(macro, site, { project });
    assert.deepEqual(diagnostics, []);
    assert.equal(target(site), COMPONENT);
    assert.equal(reader.readStr(f.arg(site, 0)), "", "no dev identity without a declaration");
    const { call } = propsOf(f, reader, site);
    assert.equal(target(call), "app:src/ui.ts#Card", "the component is called directly");
    // release: static values are data; dev keeps them getters (a key added at the site stays a hot patch), handlers stay data
    const stat = project.dev ? "getter" : "field";
    assert.deepEqual(literalMembers(w), { label: stat, value: "getter", onPick: "field", children: stat });
  }
});

test("an all-static props literal is a plain object literal (no class), and a 0-parameter component gets no argument", () => {
  const f = lapis();
  const { w, str } = f;
  const site = element(f, "app:src/ui.ts#Badge", [["variant", str("info")]], [str("New")]);
  w.addRoot(T.createTirBuilder(w).exprStmt(site));
  const { reader } = expandIn(f, site, RELEASE, 1);
  verify(f);
  const { props } = propsOf(f, reader, site);
  assert.ok(w.is(props, T.HK_OBJECT_LIT));
  // a component with no props parameter
  const g = lapis();
  const none = g.imported("app:src/ui.ts#Spacer", g.fn(g.u));
  const factory = g.w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, g.fn(g.u, g.u, g.u));
  const zero = T.emitCallRecv(g.w, T.TK_JSX_ELEM, g.u, none, factory, []);
  const ctx = g.run(macro, zero, { project: RELEASE });
  assert.deepEqual(ctx.diagnostics, []);
  assert.equal(ctx.reader.readCallArgs(propsOf(g, ctx.reader, zero).call).length, 0);
});

test("a typed spread on a built-in element forwards only the keys its source declares and the element takes, guarded by 'k' in src", () => {
  const f = lapis();
  const { w, tt, s, n, v, fn, input } = f;
  const src = () => input("rest", tt.internObject({ members: [optional("onClick", fn(v)), optional("id", s), optional("data-side", s), { name: "foo", type: n }] }));
  const site = element(f, VIEW, [{ spread: src() }]);
  w.addRoot(T.createTirBuilder(w).exprStmt(site));
  const ctx = expandIn(f, site, RELEASE, 1);
  assert.deepEqual(ctx.diagnostics, []);
  verify(f);
  const list = commands(f, ctx.reader, site);
  const guarded = list.filter((c) => c.guarded).map((c) => c.name);
  assert.ok(guarded.includes("listen"), "onClick: a guarded listen");
  assert.equal(guarded.length, 3, "onClick, id and data-side; foo is not an attribute of View");
  assert.ok(!list.some((c) => c.name === "attrNamed"));
});

test("a spread of an open type (unknown, an index signature) is a compile error", () => {
  for (const open of ["unknown", "index"]) {
    const f = lapis();
    const { w, tt, s, u, input } = f;
    const type = open === "unknown" ? u : tt.internObject({ members: [], stringIndex: { valueType: s, readonly: false } });
    const site = element(f, VIEW, [{ spread: input("bag", type) }]);
    w.addRoot(T.createTirBuilder(w).exprStmt(site));
    const ctx = expandIn(f, site, RELEASE, 1);
    assert.equal(ctx.diagnostics.length, 1);
    assert.match(ctx.diagnostics[0].message, /closed set of keys/);
  }
});

test("one property read per source for a merged key", () => {
  const f = lapis();
  const t = f.tt.internObject({ members: [optional("key", f.s)] });
  const site = element(f, "app:src/ui.ts#Card", ["a", "b"].map(name => ({ spread: f.input(name, t) })));
  f.w.addRoot(f.b.exprStmt(site));
  const ctx = expandIn(f, site, RELEASE, 1);
  assert.deepEqual(ctx.diagnostics, []);
  verify(f);
  const reads = [];
  for (let i = 1; i < f.w.nodeCount; i++) if (f.w.is(i, T.HK_PROP)) reads.push(ctx.reader.readProp(i).name);
  assert.deepEqual(reads, ["key", "key"]);
});

test("spreads on a component merge into getters: the later source with 'k' in src wins", () => {
  const f = lapis();
  const { w, tt, s, input } = f;
  const t = tt.internObject({ members: [optional("tone", s), optional("onPick", f.fn(f.v))] });
  const site = element(f, "app:src/ui.ts#Card", [{ spread: input("a", t) }, { spread: input("b", t) }]);
  w.addRoot(T.createTirBuilder(w).exprStmt(site));
  const ctx = expandIn(f, site, RELEASE, 1);
  assert.deepEqual(ctx.diagnostics, []);
  verify(f);
  assert.deepEqual(literalMembers(w), { tone: "getter", onPick: "getter" });
});

test("a spread on a component whose props type is a union forwards the keys of every member", () => {
  const f = lapis();
  const { w, tt, s, n, u, fn, input, imported } = f;
  const single = tt.internObject({ members: [optional("tone", s)] }), multiple = tt.internObject({ members: [optional("size", n)] });
  const src = tt.internObject({ members: [optional("tone", s), optional("size", n), optional("other", s)] });
  const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, fn(u, u, u));
  const spread = T.emitUnary(w, T.TK_JSX_SPREAD, T.NO_TYPE, input("p", src), 0);
  const site = T.emitCallRecv(w, T.TK_JSX_ELEM, u, imported("app:src/ui.ts#Accordion", fn(u, tt.internUnion([single, multiple]))), factory, [spread]);
  w.addRoot(T.createTirBuilder(w).exprStmt(site));
  const ctx = expandIn(f, site, RELEASE, 1);
  assert.deepEqual(ctx.diagnostics, []);
  verify(f);
  assert.deepEqual(literalMembers(w), { tone: "getter", size: "getter" });
});

/** `({ variant = "primary", label, ...rest }: P) => <View {...rest} data-v={variant}>{label}</View>` (a marked parameter). */
function component(extra) {
  const f = lapis();
  const { w, tt, b, s, u, v, fn, id } = f;
  const restTy = tt.internObject({ members: [optional("onClick", fn(v)), optional("id", s)] });
  const P = tt.internObject({ members: [optional("variant", s), { name: "label", type: s, flags: 0 }, optional("onClick", fn(v)), optional("id", s)] });
  const p = w.addBind("__0", P, T.BIND_PARAM | T.BIND_FLAG_PARAM_PATTERN);
  const variant = w.addBind("variant", s, T.BIND_LET), label = w.addBind("label", s, T.BIND_LET), rest = w.addBind("rest", restTy, T.BIND_LET);
  const pattern = b.patObject([
    b.patProp(w.internStr("variant"), id(variant), b.litStr(s, "primary")),
    b.patProp(w.internStr("label"), id(label)),
    b.patProp(T.NO_STR, id(rest), T.NO_NODE, true),
  ]);
  const decl = b.varStmt(T.VAR_LET, pattern, id(p));
  const restUse = extra?.(f, id(rest));
  const view = element(f, VIEW, [{ spread: restUse ? id(p) : id(rest) }, ["data-v", id(variant)]], [id(label)]);
  const stmts = [decl, ...(restUse ? [b.exprStmt(restUse)] : []), b.returnStmt(view)];
  const arrow = b.arrowFn(fn(u, P), T.NO_DEF, b.block(stmts), [id(p)]);
  w.addRoot(b.exprStmt(arrow));
  const jsxImport = Array.from({ length: w.importCount }, (_, i) => w.getImport(i)).findIndex((r) => r.declPath === "jsx");
  const ctx = T.createTirMacroCtx({ work: w, resolver: f.resolver, project: RELEASE, site: T.NO_NODE, importIndex: jsxImport, expansionId: 1 });
  macro(ctx);
  assert.deepEqual(ctx.diagnostics, []);
  return { f, ctx, pattern, arrow, view, rest };
}

test("props destructuring becomes lazy reads of the parameter; rest is a static projection the spread forwards", () => {
  const { f, ctx, pattern, arrow, view } = component();
  const { reader } = ctx;
  assert.deepEqual(reader.readObjectPattern(pattern), { props: [], rest: T.NO_NODE }, "lazy props and rest leave the pattern");
  const body = reader.readBlockStmts(reader.readArrowFn(arrow).body);
  assert.equal(body.length, 3, "pattern slot, const rest = __0, return");
  const restDecl = reader.readVarStmt(body[1]);
  assert.ok(f.w.is(restDecl.decls[0].init, T.TK_IDENT), "rest is the props object itself (a static key projection)");
  const el = reader.readJsxElement(view);
  const dataV = reader.readJsxAttr(el.attrs[1]).value;
  assert.ok(f.w.is(dataV, T.TK_CALL), "variant evaluates $p.variant once via a helper closure");
  const countPropReads = (n) => {
    if (n === T.NO_NODE) return 0;
    let total = f.w.is(n, T.HK_PROP) ? 1 : 0;
    reader.forEachChild(n, (c) => { total += countPropReads(c); });
    return total;
  };
  assert.equal(countPropReads(dataV), 1, "destructured default reads $p.variant only once");
  assert.ok(f.w.is(el.children[0], T.HK_PROP), "label reads $p.label");
  // the JSX site then forwards rest's keys with 'k' in guards
  const site = expandIn(f, view, RELEASE, 2);
  assert.deepEqual(site.diagnostics, []);
  verify(f);
  const guarded = commands(f, site.reader, view).filter((c) => c.guarded).map((c) => c.name);
  assert.equal(guarded.length, 2, "onClick and id (variant and label are not forwarded)");
});

test("rest flowing into a non-JSX value position stays JS's own rest; the named props still read lazily", () => {
  const { f, ctx, pattern, view } = component((g, restRead) => g.call("app:src/util.ts#helper", g.v, [restRead]));
  const kept = ctx.reader.readObjectPattern(pattern);
  assert.deepEqual(kept.props.map((p) => p.key), ["variant", "label"], "the pattern keeps every prop, so rest still excludes them");
  assert.notEqual(kept.rest, T.NO_NODE);
  const el = ctx.reader.readJsxElement(view);
  assert.ok(f.w.is(reader(ctx).readJsxAttr(el.attrs[1]).value, T.TK_CALL));
  verify(f);
});
const reader = (ctx) => ctx.reader;

test("a function that writes a destructured binding keeps the eager destructuring", () => {
  const f = lapis();
  const { w, tt, b, s, u, fn, id, str } = f;
  const P = tt.internObject({ members: [optional("tone", s)] });
  const p = w.addBind("__0", P, T.BIND_PARAM | T.BIND_FLAG_PARAM_PATTERN);
  const tone = w.addBind("tone", s, T.BIND_LET);
  const pattern = b.patObject([b.patProp(w.internStr("tone"), id(tone), str("a"))]);
  const write = T.emitBinary(w, T.TK_ASSIGN, s, id(tone), str("b"), T.AOP_ASSIGN);
  const view = element(f, VIEW, [["data-tone", id(tone)]]);
  const arrow = b.arrowFn(fn(u, P), T.NO_DEF, b.block([b.varStmt(T.VAR_LET, pattern, id(p)), b.exprStmt(write), b.returnStmt(view)]), [id(p)]);
  w.addRoot(b.exprStmt(arrow));
  const jsxImport = Array.from({ length: w.importCount }, (_, i) => w.getImport(i)).findIndex((r) => r.declPath === "jsx");
  const ctx = T.createTirMacroCtx({ work: w, resolver: f.resolver, project: RELEASE, site: T.NO_NODE, importIndex: jsxImport, expansionId: 1 });
  macro(ctx);
  assert.equal(ctx.reader.readObjectPattern(pattern).props.length, 1, "unchanged");
});

test("writing a member of a destructured prop reads the prop: it stays lazy", () => {
  const f = lapis();
  const { w, tt, b, s, u, fn, id, str } = f;
  const Model = tt.internObject({ members: [{ name: "title", type: s, flags: 0 }] });
  const P = tt.internObject({ members: [{ name: "model", type: Model, flags: 0 }] });
  const p = w.addBind("__0", P, T.BIND_PARAM | T.BIND_FLAG_PARAM_PATTERN);
  const model = w.addBind("model", Model, T.BIND_LET);
  const pattern = b.patObject([b.patProp(w.internStr("model"), id(model))]);
  const title = () => b.prop(s, id(model), w.internStr("title"));
  const write = T.emitBinary(w, T.TK_ASSIGN, s, title(), str("b"), T.AOP_ASSIGN);
  const view = element(f, VIEW, [["data-title", title()]]);
  const arrow = b.arrowFn(fn(u, P), T.NO_DEF, b.block([b.varStmt(T.VAR_LET, pattern, id(p)), b.exprStmt(write), b.returnStmt(view)]), [id(p)]);
  w.addRoot(b.exprStmt(arrow));
  const jsxImport = Array.from({ length: w.importCount }, (_, i) => w.getImport(i)).findIndex((r) => r.declPath === "jsx");
  const ctx = T.createTirMacroCtx({ work: w, resolver: f.resolver, project: RELEASE, site: T.NO_NODE, importIndex: jsxImport, expansionId: 1 });
  macro(ctx);
  assert.equal(ctx.reader.readObjectPattern(pattern).props.length, 0, "lazy");
});

test("an empty built-in element emits a valid void build closure with zero commands", () => {
  const f = lapis();
  const site = element(f, VIEW, []);
  f.w.addRoot(T.createTirBuilder(f.w).exprStmt(site));
  const ctx = expandIn(f, site, RELEASE, 1);
  assert.deepEqual(ctx.diagnostics, []);
  assert.deepEqual(commands(f, ctx.reader, site), []);
  verify(f);
});

test("calling a destructured prop preserves undefined receiver via sequence expression (0, $p.fn)()", () => {
  const f = lapis();
  const { w, tt, b, s, u, fn, id } = f;
  const P = tt.internObject({ members: [{ name: "read", type: fn(s), flags: 0 }] });
  const p = w.addBind("__0", P, T.BIND_PARAM | T.BIND_FLAG_PARAM_PATTERN);
  const readBind = w.addBind("read", fn(s), T.BIND_LET);
  const pattern = b.patObject([b.patProp(w.internStr("read"), id(readBind))]);
  const callRead = b.call(s, id(readBind), []);
  const view = element(f, VIEW, [["id", callRead]]);
  const arrow = b.arrowFn(fn(u, P), T.NO_DEF, b.block([b.varStmt(T.VAR_LET, pattern, id(p)), b.returnStmt(view)]), [id(p)]);
  w.addRoot(b.exprStmt(arrow));
  const jsxImport = Array.from({ length: w.importCount }, (_, i) => w.getImport(i)).findIndex((r) => r.declPath === "jsx");
  const ctx = T.createTirMacroCtx({ work: w, resolver: f.resolver, project: RELEASE, site: T.NO_NODE, importIndex: jsxImport, expansionId: 1 });
  macro(ctx);
  assert.deepEqual(ctx.diagnostics, []);
  const callee = ctx.reader.readCallee(callRead);
  assert.ok(w.is(callee, T.HK_SEQ), "callee must be (0, $p.read), not a member HK_PROP");
  const site = expandIn(f, view, RELEASE, 2);
  assert.deepEqual(site.diagnostics, []);
  verify(f);
});

test("nullable and union spreads guard nullish sources and union colliding/absent branch types", () => {
  const f = lapis();
  const { w, tt, s, n, b: builder, input } = f;
  const undef = tt.internUndefined(), nul = tt.internNull();
  const branchA = tt.internObject({ members: [{ name: "id", type: s, flags: 0 }, { name: "onlyA", type: s, flags: 0 }] });
  const branchB = tt.internObject({ members: [{ name: "id", type: n, flags: 0 }] });
  const unionNullable = tt.internUnion([branchA, branchB, undef, nul]);
  const cardTy = tt.internObject({
    members: [
      optional("id", tt.internUnion([s, n])),
      optional("onlyA", s),
    ],
  });
  const cardFn = f.fn(f.u, cardTy);
  const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, f.fn(f.u, f.u, f.u));
  const spNode = T.emitUnary(w, T.TK_JSX_SPREAD, T.NO_TYPE, input("p", unionNullable), 0);
  const compSite = T.emitCallRecv(w, T.TK_JSX_ELEM, f.u, f.imported("app:src/ui.ts#UnionCard", cardFn), factory, [spNode]);
  const viewSite = element(f, VIEW, [{ spread: input("q", tt.internUnion([tt.internObject({ members: [optional("id", s)] }), undef])) }]);
  w.addRoot(builder.exprStmt(compSite));
  w.addRoot(builder.exprStmt(viewSite));
  assert.deepEqual(expandIn(f, compSite, RELEASE, 1).diagnostics, []);
  assert.deepEqual(expandIn(f, viewSite, RELEASE, 2).diagnostics, []);
  verify(f);
});

test("overloaded component spread resolves against the matching overload signature instead of signatures[0]", () => {
  const f = lapis();
  const { w, tt, s, n, u, b, input, imported } = f;
  const sigA = { params: [{ name: "p", type: tt.internObject({ members: [{ name: "a", type: s, flags: 0 }] }) }], returnType: u };
  const sigB = { params: [{ name: "p", type: tt.internObject({ members: [{ name: "b", type: n, flags: 0 }] }) }], returnType: u };
  const overloaded = tt.internFunc([sigA, sigB]);
  const factory = w.addImport("@lapisui/core:src/jsx-runtime.ts", "jsx", T.IMP_FUNC, f.fn(u, u, u));
  const spread = T.emitUnary(w, T.TK_JSX_SPREAD, T.NO_TYPE, input("p", tt.internObject({ members: [{ name: "b", type: n, flags: 0 }] })), 0);
  const site = T.emitCallRecv(w, T.TK_JSX_ELEM, u, imported("app:src/ui.ts#Over", overloaded), factory, [spread]);
  w.addRoot(b.exprStmt(site));
  const ctx = expandIn(f, site, RELEASE, 1);
  assert.deepEqual(ctx.diagnostics, []);
  verify(f);
  assert.deepEqual(literalMembers(w), { b: "getter" });
});

test("a BIND_PARAM spread source that is reassigned in the function body is snapshotted via IIFE", () => {
  const f = lapis();
  const { w, tt, b, s, u, fn, id } = f;
  const P = tt.internObject({ members: [{ name: "id", type: s, flags: 0 }] });
  const p = w.addBind("p", P, T.BIND_PARAM);
  const view = element(f, VIEW, [{ spread: id(p) }]);
  const other = f.input("other", P);
  const reassign = T.emitBinary(w, T.TK_ASSIGN, P, id(p), other, T.AOP_ASSIGN);
  const arrow = b.arrowFn(fn(u, P), T.NO_DEF, b.block([b.varStmt(T.VAR_CONST, id(w.addBind("res", u, T.BIND_CONST)), view), b.exprStmt(reassign)]), [id(p)]);
  w.addRoot(b.exprStmt(arrow));
  const ctx = expandIn(f, view, RELEASE, 1);
  assert.deepEqual(ctx.diagnostics, []);
  verify(f);
  // view was replaced in place by an IIFE call `((__sp0) => hostElement(...))(p)` rather than bare `hostElement(...)`
  assert.ok(w.is(ctx.reader.readCallee(view), T.TK_ARROW_FN), "reassigned parameter spread must be snapshotted by an IIFE");
});

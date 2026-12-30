// The compile-time DX checks report the same diagnostics (code TSS0019 / TSS0020 and text) natively (TIR macro) and on
// the Web (transform.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { lapis, T, macro } from "./support/lapis-segment.mjs";
import { transform } from "../dist/lapis-compiler/src/transform.js";
import { dxMessages, dynamicClassMessage, controlMessages } from "../dist/lapis-compiler/src/dx-messages.js";
import { TransformError } from "../dist/lapis-compiler/src/errors.js";

const TEXT = "@lapisui/core:src/dom/elements.ts#Text", VIEW = "@lapisui/core:src/dom/elements.ts#View";

/** Native: the warning messages of one JSX site built by `build(f)`. */
function native(build) {
  const f = lapis();
  const site = build(f);
  return f.run(macro, site).diagnostics.map(d => ({ code: d.code, message: d.message }));
}
/** Web: the warnings of one module. */
function web(body) {
  const text = `import { View, Text } from "@lapisui/core";\ndeclare const c: boolean, xs: number[], p: Promise<void>, other: { currentTarget: unknown };\nexport const App = () => ${body};\n`;
  return transform({ text, file: "app.tsx" }).warnings.map(w => ({ code: w.code, message: w.message }));
}
const only = (list, w) => assert.deepEqual(list, [{ code: w.code, message: w.message }]);

test("TSS0019 natively: cond && <X/>, c ? <A/> : …, xs.map(x => <X/>) warn; plain values do not", () => {
  const bool = f => f.input("c", f.tt.internPrimitive(T.TY_BOOLEAN));
  const list = f => f.input("xs", f.tt.internArray(f.n));
  const map = (f, body) => {
    const x = f.w.addBind("x", f.n, T.BIND_PARAM);
    const callee = f.b.prop(f.u, list(f), f.w.internStr("map"));
    return f.b.call(f.u, callee, [f.b.arrowFn(f.fn(f.u, f.n), T.NO_DEF, body(f, x), [f.id(x)])]);
  };
  // positive
  only(native(f => f.jsx(VIEW, {}, [f.b.logical(f.u, T.LOP_AND, bool(f), f.jsx(TEXT, {}, [f.str("a")]))])), dxMessages.and);
  only(native(f => f.jsx(VIEW, {}, [f.b.cond(f.u, bool(f), f.jsx(TEXT, {}, [f.str("a")]), f.str("b"))])), dxMessages.cond);
  only(native(f => f.jsx(VIEW, {}, [map(f, f2 => f2.jsx(TEXT, {}, [f2.str("row")]))])), dxMessages.map);
  // negative
  assert.deepEqual(native(f => f.jsx(VIEW, {}, [f.b.logical(f.u, T.LOP_AND, bool(f), f.str("a"))])), []);
  assert.deepEqual(native(f => f.jsx(VIEW, {}, [f.b.cond(f.u, bool(f), f.str("a"), f.str("b"))])), []);
  assert.deepEqual(native(f => f.jsx(VIEW, {}, [map(f, (f2, x) => f2.b.binary(f2.n, T.BOP_MUL, f2.id(x), f2.num(2)))])), []);
});

test("TSS0019 on the Web: the same three shapes warn with the same messages; plain values do not", () => {
  only(web(`<View>{c && <Text>a</Text>}</View>`), dxMessages.and);
  only(web(`<View>{c ? <Text>a</Text> : "b"}</View>`), dxMessages.cond);
  only(web(`<View>{xs.map(x => <Text>{x}</Text>)}</View>`), dxMessages.map);
  assert.deepEqual(web(`<View>{c && "a"}</View>`), []);
  assert.deepEqual(web(`<View>{c ? "a" : "b"}</View>`), []);
  assert.deepEqual(web(`<View>{xs.map(x => x * 2)}</View>`), []);
});

test("TSS0020 natively: currentTarget read in a nested function or after an await warns; a synchronous read does not", () => {
  const voidTy = f => f.u;
  // handler(e) => body; `async` sets the async flag
  const handler = (f, body, isAsync = false) => {
    const e = f.w.addBind("e", f.u, T.BIND_PARAM);
    return f.b.arrowFn(f.fn(voidTy(f), f.u), T.NO_DEF, body(f, e), [f.id(e)], isAsync ? T.FLAG_FN_ASYNC : 0);
  };
  const target = (f, e) => f.b.prop(f.u, f.id(e), f.w.internStr("currentTarget"));
  const nested = (f, inner) => f.b.arrowFn(f.fn(f.u), T.NO_DEF, inner);
  const site = (f, h) => f.jsx(VIEW, { onClick: h });
  // positive: a timer-style closure, an expression after `await`, a nested function's return
  only(native(f => site(f, handler(f, (f2, e) => f2.b.call(f2.u, f2.input("setTimeout", f2.u), [nested(f2, target(f2, e))])))), dxMessages.currentTarget);
  only(native(f => site(f, handler(f, (f2, e) => f2.b.block([
    f2.b.exprStmt(f2.b.awaitExpr(f2.u, f2.input("p", f2.u))), f2.b.exprStmt(target(f2, e))]), true))), dxMessages.currentTarget);
  only(native(f => site(f, handler(f, (f2, e) => f2.b.block([f2.b.returnStmt(nested(f2, target(f2, e)))])))), dxMessages.currentTarget);
  // negative: a synchronous read, a read before the first await, another object's currentTarget in a closure
  assert.deepEqual(native(f => site(f, handler(f, (f2, e) => target(f2, e)))), []);
  assert.deepEqual(native(f => site(f, handler(f, (f2, e) => f2.b.block([
    f2.b.exprStmt(target(f2, e)), f2.b.exprStmt(f2.b.awaitExpr(f2.u, f2.input("p", f2.u)))]), true))), []);
  assert.deepEqual(native(f => site(f, handler(f, (f2) => nested(f2, f2.b.prop(f2.u, f2.input("other", f2.u), f2.w.internStr("currentTarget")))))), []);
});

test("TSS0020 on the Web: the same cases with the same message", () => {
  only(web(`<View onClick={e => setTimeout(() => e.currentTarget)}/>`), dxMessages.currentTarget);
  only(web(`<View onClick={async e => { await p; e.currentTarget; }}/>`), dxMessages.currentTarget);
  only(web(`<View onClick={function (e) { return () => e.currentTarget; }}/>`), dxMessages.currentTarget);
  assert.deepEqual(web(`<View onClick={e => e.currentTarget}/>`), []);
  assert.deepEqual(web(`<View onClick={async e => { const el = e.currentTarget; await p; void el; }}/>`), []);
  assert.deepEqual(web(`<View onClick={e => () => other.currentTarget}/>`), []);
});

test("rule 2 natively: a template literal with substitutions in class (also in arrays and conditionals) is an error in dev and release", () => {
  const template = (f) => f.b.template(f.s, [f.str("w-"), f.input("n", f.s), f.str("")]);
  const errors = (build, dev) => {
    const f = lapis();
    const site = f.jsx(VIEW, { class: build(f) });
    return f.run(macro, site, { project: { dir: "", dev, locales: ["en"], readText: () => undefined } }).diagnostics
      .filter(d => d.severity !== "warning").map(d => d.message);
  };
  for (const dev of [true, false]) {
    // positive: directly, inside an array, inside a conditional
    assert.deepEqual(errors(f => template(f), dev), [dynamicClassMessage], "template, dev=" + dev);
    assert.deepEqual(errors(f => f.b.arrayLit(f.tt.internArray(f.s), [f.str("p-2"), template(f)]), dev), [dynamicClassMessage], "array, dev=" + dev);
    assert.deepEqual(errors(f => f.b.cond(f.s, f.input("c", f.tt.internPrimitive(T.TY_BOOLEAN)), template(f), f.str("w-2")), dev), [dynamicClassMessage], "cond, dev=" + dev);
    // negative: literals, an array of literals, a conditional of literals
    assert.deepEqual(errors(f => f.str("p-2 w-4"), dev), []);
    assert.deepEqual(errors(f => f.b.arrayLit(f.tt.internArray(f.s), [f.str("p-2"), f.str("w-4")]), dev), []);
    assert.deepEqual(errors(f => f.b.cond(f.s, f.input("c", f.tt.internPrimitive(T.TY_BOOLEAN)), f.str("w-4"), f.str("w-2")), dev), []);
  }
});

test("rule 2 on the Web: the same forms fail the transform; literal forms pass", () => {
  const run = body => transform({ text: `import { View } from "@lapisui/core";\ndeclare const n: number, c: boolean;\nexport const App = () => ${body};\n`, file: "app.tsx" });
  for (const bad of ["<View class={`w-${n}`}/>", "<View class={['p-2', `w-${n}`]}/>", "<View class={c ? `w-${n}` : 'w-2'}/>"])
    assert.throws(() => run(bad), e => e instanceof TransformError && e.message.includes(dynamicClassMessage), bad);
  for (const good of ["<View class='p-2 w-4'/>", "<View class={['p-2', 'w-4']}/>", "<View class={c ? 'w-4' : 'w-2'}/>", "<View class={`p-2 w-4`}/>"])
    assert.doesNotThrow(() => run(good), good);
});

const SHOW = "@lapisui/core:src/runtime/control.ts#Show", SWITCH = "@lapisui/core:src/runtime/control.ts#Switch", MATCH = "@lapisui/core:src/runtime/control.ts#Match", ELSE = "@lapisui/core:src/runtime/control.ts#Else";
const controlTexts = new Set(Object.values(controlMessages));
/** Native: the rule-1 errors of a JSX site (other diagnostics of these synthetic sites are not this rule's). */
function controlErrors(build) {
  const f = lapis();
  const site = build(f);
  return f.run(macro, site).diagnostics.map(d => d.message).filter(m => controlTexts.has(m));
}

test("rule 1 natively: <Else> only once, last, inside <Show>/<Switch> and not with fallback; <Switch> takes <Match>/<Else>", () => {
  const el = (f, key, attrs = {}, kids = []) => f.jsx(key, attrs, kids);
  const t = f => el(f, TEXT, {}, [f.str("x")]);
  const when = f => f.input("c", f.tt.internPrimitive(T.TY_BOOLEAN));
  // positive
  assert.deepEqual(controlErrors(f => el(f, VIEW, {}, [el(f, ELSE, {}, [t(f)])])), [controlMessages.elseOutside]);
  assert.deepEqual(controlErrors(f => el(f, SHOW, { when: when(f) }, [el(f, ELSE, {}, [t(f)]), t(f)])), [controlMessages.elseNotLast]);
  assert.deepEqual(controlErrors(f => el(f, SWITCH, {}, [el(f, MATCH, { when: when(f) }, [t(f)]), el(f, ELSE, {}, [t(f)]), el(f, ELSE, {}, [t(f)])])),
    [controlMessages.elseNotLast, controlMessages.elseRepeated]);
  assert.deepEqual(controlErrors(f => el(f, SWITCH, {}, [el(f, MATCH, { when: when(f) }, [t(f)]), el(f, VIEW)])), [controlMessages.switchChild]);
  assert.deepEqual(controlErrors(f => el(f, SHOW, { when: when(f), fallback: t(f) }, [t(f), el(f, ELSE, {}, [t(f)])])), [controlMessages.retiredFallback]);
  // negative
  assert.deepEqual(controlErrors(f => el(f, SHOW, { when: when(f) }, [t(f), el(f, ELSE, {}, [t(f)])])), []);
  assert.deepEqual(controlErrors(f => el(f, SWITCH, {}, [el(f, MATCH, { when: when(f) }, [t(f)]), el(f, MATCH, { when: when(f) }, [t(f)]), el(f, ELSE, {}, [t(f)])])), []);
  assert.deepEqual(controlErrors(f => el(f, SHOW, { when: when(f), fallback: t(f) }, [t(f)])), [controlMessages.retiredFallback]);
});

test("rule 1 on the Web: the same cases fail the transform with the same messages", () => {
  const run = body => transform({ text: `import { View, Text, Show, Switch, Match, Else } from "@lapisui/core";\ndeclare const c: boolean;\nexport const App = () => ${body};\n`, file: "app.tsx" });
  const bad = [
    ["<View><Else><Text>x</Text></Else></View>", controlMessages.elseOutside],
    ["<Show when={c}><Else><Text>x</Text></Else><Text>y</Text></Show>", controlMessages.elseNotLast],
    ["<Switch><Match when={c}><Text>x</Text></Match><Else>a</Else><Else>b</Else></Switch>", controlMessages.elseNotLast],
    ["<Switch><Match when={c}><Text>x</Text></Match><View/></Switch>", controlMessages.switchChild],
    ...["<Show when={c}", "<Switch"].map(tag => [tag + " fallback={<Text>f</Text>} />", controlMessages.retiredFallback]),
    ["<Show when={c}" + " fallback={<Text>f</Text>}><Text>x</Text><Else><Text>y</Text></Else></Show>", controlMessages.retiredFallback],
  ];
  for (const [body, message] of bad) assert.throws(() => run(body), e => e instanceof TransformError && e.message.includes(message), body);
  for (const body of ["<Show when={c}><Text>x</Text><Else><Text>y</Text></Else></Show>", "<Switch><Match when={c}>a</Match><Match when={!c}>b</Match><Else>c</Else></Switch>"])
    assert.doesNotThrow(() => run(body), body);
});

test("native control flow keeps the expanded Else marker visible to its parent", () => {
  for (const parent of [SHOW, SWITCH]) {
    const f = lapis();
    const marker = f.call(ELSE, f.u, [f.object({children: f.str("off")})]);
    const site = f.jsx(parent, {}, [marker]);
    const {reader, diagnostics} = f.run(macro, site);
    assert.deepEqual(diagnostics, []);
    for (let i = 0; i < reader.importCount(); i++)
      assert.notEqual(reader.getImport(i).defKey, "@lapisui/core:src/runtime/runtime.ts#expression");
  }
});

// A native built-in JSX element lowers to lapis host commands, dev and release
// alike. `<View class="row" data-state={s()} onClick={f}>…</View>` becomes
//
//   hostElement(0, (n) => (setClass(n, "row"), listen(n, 0, f), attrEffect(n, 31, () => s()), children(n, …)))
//
// Kinds, events, fixed attributes and style properties are integer constants from lapis/src/dom/command-ids.ts and the style table order
// (style-props.ts NAMES, the order of the generated lapis style table), so this module keeps no state across modules (MacroWorkers
// stay stateless) and writes no forward reference into $finalize. A value that cannot read reactive state is set once; anything
// else gets a reader closure the runtime binds (with no effect when its first read tracks nothing). Commands come in the order
// ElementView binds props (style properties in table order, attributes, handlers, link action, data-*,
// children), so the host sees the same operation sequence as before.
import { makeDefKey, makeModuleKey, TY_VOID, TY_NUMBER, TY_STRING, TY_BOOLEAN, TY_FUNC, ASSERT_AS, NO_NODE } from "@typelith/compiler/macro-sdk";
import type { TirMacroContext, ExprId, LocalTypeId, DefKey } from "@typelith/compiler/macro-sdk";
import { BindingSpec, ELEMENT_KINDS, EVENT_PROPS, FIXED_ATTR_NAMES } from "@lapisui/core/compiler-contracts";
import { NAMES } from "../style-props.js";

const COMMANDS = makeModuleKey("@lapisui/core", "src/dom/commands.ts");
export const DEF_HOST_ELEMENT = makeDefKey(COMMANDS, "hostElement");
export const DEF_HOST_ELEMENT_AT = makeDefKey(COMMANDS, "hostElementAt");
const cmd = (name: string): DefKey => makeDefKey(COMMANDS, name);
const DEF_CLASS_STYLE = makeDefKey(makeModuleKey("@lapisui/core", "src/host/native/session.ts"), "classStyle");
const DEF_ATTR_ID = makeDefKey(makeModuleKey("@lapisui/core", "src/dom/attr-ids.ts"), "attrId");

/** FNV-1a of a literal: the stable part of its prologue constant's name, and the boot data of finalize. */
export function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}
/**
 * Release: a literal's id interned once in the module prologue (`const $S_<hash> = classStyle("…")`, `const $A_<hash> =
 * attrId("data-…")`), so the mount reads a module constant. Dev keeps the literal at the site: a new prologue constant changes the
 * module's initialization, which hot reload cannot patch in place, and every class edit would restart the app.
 */
function prologueId(ctx: TirMacroContext, prefix: string, def: DefKey, text: string): ExprId {
  const { editor, reader } = ctx;
  const strTy = editor.internPrimitiveType(TY_STRING);
  const bind = editor.prologueConst(def + "\n" + text, prefix + hashOf(text), () => editor.callDef(def, [editor.litStr(strTy, text)]));
  const record = reader.getBind(bind);
  return editor.ident(record.typeId, bind, editor.internStr(record.name));
}

const STYLE_IDS = new Map<string, number>();
for (const name of NAMES.keys()) STYLE_IDS.set(name, STYLE_IDS.size);

/** One property of a `style={{ … }}` literal (validated, keyframes resolved). */
export interface StyleLiteralMember { readonly name: string; readonly value: ExprId; readonly dynamic: boolean }

export interface ElementLowering {
  readonly kind: string;
  /**
   * The winning value of each prop key (explicit attributes, spread reads with their `'k' in` precedence, children); `guard` is
   * `'k' in src` when only a spread supplies the key: its command runs when the source has it.
   */
  readonly entries: ReadonlyMap<string, { readonly expr: ExprId; readonly guard?: ExprId | undefined }>;
  /** Explicit data-* / aria-* attributes, in source order. */
  readonly html: readonly { readonly key: string; readonly expr: ExprId; readonly guard?: ExprId | undefined }[];
  /** The style literal, when `style` is one (entries' style value is then NO_NODE). */
  readonly style: readonly StyleLiteralMember[] | undefined;
  readonly children: ExprId | undefined;
  readonly dynamic: (e: ExprId) => boolean;
  readonly literal: (e: ExprId) => string | undefined;
  /** `lith dev --inspect`: the element and class-literal site closures. */
  readonly sites: { readonly site: ExprId; readonly classSite: ExprId } | undefined;
  readonly result: LocalTypeId;
}

function paramsOf(ctx: TirMacroContext, defKey: DefKey): readonly LocalTypeId[] {
  const entry = ctx.types.getType(ctx.reader.getBind(ctx.editor.importValue(defKey)).typeId);
  if (entry === undefined || entry.tag !== TY_FUNC || entry.signatures.length === 0) throw new Error("lapis: " + defKey + " is not a function");
  return entry.signatures[0]!.params.map((p) => p.type);
}
function returnOf(ctx: TirMacroContext, fnTy: LocalTypeId): LocalTypeId {
  const entry = ctx.types.getType(fnTy);
  if (entry === undefined || entry.tag !== TY_FUNC || entry.signatures.length === 0) throw new Error("lapis: a command reader is not a function type");
  return entry.signatures[0]!.returnType;
}

/** `hostElement(kind, (n) => (…commands…))` for one built-in element. */
export function lowerElement(ctx: TirMacroContext, el: ElementLowering): ExprId {
  const { editor } = ctx;
  const voidTy = editor.internPrimitiveType(TY_VOID);
  const numTy = editor.internPrimitiveType(TY_NUMBER);
  const strTy = editor.internPrimitiveType(TY_STRING);
  const boolTy = editor.internPrimitiveType(TY_BOOLEAN);
  const num = (v: number): ExprId => editor.litNum(numTy, v);
  const host = el.sites === undefined ? DEF_HOST_ELEMENT : DEF_HOST_ELEMENT_AT;
  const kind = ELEMENT_KINDS.indexOf(el.kind as (typeof ELEMENT_KINDS)[number]);
  if (kind < 0) throw new Error("lapis: no host element kind " + el.kind);

  const build = editor.closure(paramsOf(ctx, host)[1]!, ["n"], (param) => {
    const out: ExprId[] = [];
    let guard: ExprId | undefined;
    const call = (name: string, args: (types: readonly LocalTypeId[]) => ExprId[]): void => {
      const def = cmd(name), types = paramsOf(ctx, def);
      const command = editor.callDef(def, [param(0), ...args(types)], [], voidTy);
      out.push(guard === undefined ? command : editor.cond(voidTy, guard, command, editor.litUndef(voidTy)));
      guard = undefined;
    };
    const as = (ty: LocalTypeId, e: ExprId): ExprId => editor.typeAssert(ty, ASSERT_AS, e);
    const reader = (ty: LocalTypeId, e: ExprId): ExprId => editor.closure(ty, [], () => as(returnOf(ctx, ty), e));
    const get = (key: string): ExprId | undefined => el.entries.get(key)?.expr;
    /** The value of `key`, arming its spread guard for the next command. */
    const take = (key: string): ExprId | undefined => { const e = el.entries.get(key); guard = e?.guard; return e?.expr; };

    // style: per property of a literal (style table order), else the object
    const styleExpr = take("style");
    if (el.style !== undefined) {
      const members = el.style.map((m) => ({ ...m, id: STYLE_IDS.get(m.name) ?? -1 })).sort((a, b) => a.id - b.id);
      for (const m of members) {
        if (m.id < 0) throw new Error("lapis: no style property " + m.name);
        if (m.dynamic) call("styleEffect", (t) => [num(m.id), reader(t[2]!, m.value)]);
        else call("setStyleProp", (t) => [num(m.id), as(t[2]!, m.value)]);
      }
    } else if (styleExpr !== undefined && styleExpr !== NO_NODE) {
      call("styleObject", (t) => [reader(t[1]!, styleExpr)]);
    }
    // scroll offsets: quiet unless the element has an onScroll handler
    for (const [axis, key] of [[0, "scrollX"], [1, "scrollY"]] as const) {
      const e = take(key);
      if (e !== undefined) call("scrollAxis", (t) => [num(axis), reader(t[2]!, e), editor.litBool(boolTy, get("onScroll") === undefined)]);
    }
    for (const key of BindingSpec.attributes) {
      const e = take(key);
      // ElementView loads an image's source even when none is written (the host clears it)
      if (key === "src" && el.kind === "image") { guard = undefined; call("srcEffect", (t) => [reader(t[1]!, e ?? editor.litUndef(returnOf(ctx, t[1]!)))]); continue; }
      if (e === undefined) continue;
      if (key === "class") {
        const literal = el.literal(e);
        if (literal !== undefined && !ctx.project.dev) call("setClassStyle", (t) => [as(t[1]!, e), prologueId(ctx, "$S_", DEF_CLASS_STYLE, literal)]);
        else if (literal !== undefined) call("setClass", (t) => [as(t[1]!, e)]);
        else call("classEffect", (t) => [reader(t[1]!, e)]);
      } else if (key === "filter") call("filterEffect", (t) => [reader(t[1]!, e)]);
      else if (key !== "src") attr(key, e);
    }
    for (const id of BindingSpec.events) {
      const e = take(EVENT_PROPS[id]);
      if (e !== undefined) call("listen", (t) => [num(id), as(t[2]!, e)]);
    }
    // a link's default action (after the handlers, as ElementView registers it)
    if (el.kind === "link") call("behaviors", () => []);
    guard = undefined;
    const part = take("partAttributes");
    if (part !== undefined) call("attrList", (t) => [as(t[1]!, part)]);
    for (const h of el.html) { guard = h.guard; attr(h.key, h.expr); }
    if (el.children !== undefined) { guard = el.entries.get("children")?.guard; call("children", (t) => [as(t[1]!, el.children!)]); }
    const ref = take("ref");
    if (ref !== undefined) call("ref", (t) => [as(t[1]!, ref)]);
    const use = take("use");
    if (use !== undefined) call("attach", (t) => [reader(t[1]!, use)]);
    const focus = take("autofocus");
    if (focus !== undefined) call("autofocus", (t) => [as(t[1]!, focus)]);

    function attr(key: string, e: ExprId): void {
      const fixed = FIXED_ATTR_NAMES.indexOf(key);
      if (fixed < 0 && ctx.project.dev) { call("attrNamed", (t) => [editor.litStr(strTy, key), reader(t[2]!, e)]); return; }
      const id = (): ExprId => fixed < 0 ? prologueId(ctx, "$A_", DEF_ATTR_ID, key) : num(fixed);
      if (el.dynamic(e)) call("attrEffect", (t) => [id(), reader(t[2]!, e)]);
      else call("setAttr", (t) => [id(), as(t[2]!, e)]);
    }

    let body: ExprId | undefined = out[0];
    if (body === undefined) return editor.litUndef(voidTy);
    for (let k = 1; k < out.length; k++) body = editor.seq(voidTy, body, out[k]!);
    return body;
  });
  const args = el.sites === undefined ? [num(kind), build] : [num(kind), build, el.sites.site, el.sites.classSite];
  return editor.callDef(host, args, [], el.result);
}

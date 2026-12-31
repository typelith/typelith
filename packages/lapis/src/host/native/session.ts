import { atCaller, iconOf as iconOfMacro, styleOf as styleOfMacro } from '#macros';
import { slotOf } from "../protocol/segments.js";
import { publishTables, type StyleTable } from "./hot-tables.js";
// Native session operations for the mount host, style prelude and frame driver.
import { AttributePredicates, NodeAttributes, getNativeHost, getNativeSession, hostFor } from "./native.js";
import { ATTR_CHECKED, ATTR_DATA_STATE, ATTR_DISABLED, ATTR_SRC, attrName, attrId } from "../../dom/attr-ids.js";
// The type-only barrel also makes the factory declaration visible to the dev TIR finalizer.
// Only the finalizer emits a runtime call, so static builds do not link the parser.
import type { StyleLookup } from "@lapisui/compiler/style";

export type NodeTraceArg = string | number | boolean | null;
let trace: ((op: string, args: readonly NodeTraceArg[]) => void) | undefined;
export function setNodeTrace(fn: ((op: string, args: readonly NodeTraceArg[]) => void) | undefined): void { trace = fn; }
export function traceNode(op: string, args: readonly NodeTraceArg[]): void { trace?.(op, args); }

/** A node handle (index into the native node table + generation; 0 = none). */
export type Node = number;
/** An index into the program's style table (resolved from a class literal at compile time; 0 = no style). */
export type StyleId = number;
/** An icon of the program's icon table (resolved from a Lucide name at compile time: `<icon name="…">` / `iconOf("…")`; 0 = none). */
export type IconId = number;

// UiTree wire kinds used by both the mount host and the window driver.
export const VIEW = 1;
export const MARKER = 13;

/** Modifier keys (the `modifiers` bit set of pointer and keyboard events; UiApp.key's `mods`). */
export const enum Modifier {
  Shift = 1,
  Ctrl = 2,
  Alt = 4,
  Meta = 8,
}

function live(n: Node, what: string): number {
  if (!getNativeSession().handleHost.valid(n)) throw new Error("lapis: " + what + ": invalid node handle " + String(n));
  return n;
}

/** A new element node (detached). */
export function createElement(kind: number): Node {
  const node = getNativeSession().prepareNode(getNativeSession().handleHost.createElement(kind));
  trace?.("createElement", [node, kind]);
  return node;
}

/** A new text node with content `s` (detached). */
export function createText(s: string): Node {
  const node = getNativeSession().prepareNode(getNativeSession().handleHost.createText(s));
  trace?.("createText", [node, s]);
  return node;
}

/** Insert `child` into `parent` before `before` (0 = append). A child that is already in the tree is moved. */
export function insert(parent: Node, child: Node, before: Node): void {
  trace?.("insert", [parent, child, before]);
  getNativeSession().segments.insert(live(parent, "insert"), live(child, "insert"), before === 0 ? (0) : live(before, "insert"));
}

/** Remove `node` with its subtree; the handles become invalid. */
export function remove(node: Node, forget?: (child: Node) => void): void {
  trace?.("remove", [node]);
  const h = live(node, "remove"), session = getNativeSession();
  const clear = (n: number): void => {
    for (let child = getNativeHost().firstChild(n); child; child = getNativeHost().nextSibling(child)) clear(child);
    forget?.(n);
    session.clearNode(n);
  };
  clear(h);
  getNativeHost().removeNode(h);
}

/** Replace the content of a text node. */
export function setText(node: Node, s: string): void {
  trace?.("setText", [node, s]);
  getNativeSession().segments.text(live(node, "setText"), s);
}


/** Add (`on`) or remove a style layered over the base style (conditional layered styles; at most 4 per node). */
export function setStyleFlag(node: Node, style: StyleId, on: boolean): void {
  trace?.("setStyleFlag", [node, style, on]);
  getNativeHost().setStyleFlag(live(node, "setStyleFlag"), style, on);
}

/** Set one inline style property of `node` (JSX `style={{…}}`): `prop` is the property number of lapis-compiler's style-props.mjs
 *  (0 width, 1 height, 2 left, 3 top, 4 right, 5 bottom, 6 opacity, 7 translateX, 8 translateY, 9 position, … 62 boxShadow); `unit` 0 removes
 *  it, 1 px / a plain number (colors 0xRRGGBBAA, enum values), 2 percent (`v` in percent), 3 rem, 4 vw, 5 vh, 6 dpx, 7 calc (`v` from
 *  styleCalc), 8 auto, 9 fit-content, 10 min-content, 11 max-content. Inline styles win over the class styles, hover included. */
export function setStyleValue(node: Node, prop: number, unit: number, v: number): void {
  trace?.("setStyleValue", [node, prop, unit, v]);
  getNativeSession().segments.style(live(node, "setStyleValue"), prop, unit, v);
}

/** A run-time calc() (style={{…}}): the coefficients (px, % as a ratio, vw and vh as ratios, rem in 16 px/rem reference pixels) → the
 *  index into the calc table (the value of mode 7). Equal coefficients give the same index. */
export function styleCalc(px: number, pct: number, vw: number, vh: number, rem: number): number {
  return (getNativeSession().styles ?? precomputed).calc(px, pct, vw, vh, rem);
}

/** The icon an icon element draws (0 = none). */
export function setIcon(node: Node, icon: IconId): void {
  trace?.("setIcon", [node, icon]);
  hostFor(node).setIcon(live(node, "setIcon"), icon);
}

/** The program's icon table (generated at compile time by packages/lapis-compiler/src/icons.ts from the Lucide icons the program names; called
 *  by the generated code at startup). */
export function registerIcons(data: string): void {
  getNativeHost().registerIcons(data);
}

/** The outlines of the bundled monospace font lith-mono: the generated styles module calls it only when a style uses font-mono, so programs
 *  that do not use it do not carry the font. */
export function registerFont(data: string): void {
  getNativeHost().registerFont(data);
}

/** The theme's font families: the generated styles module calls it at startup with the families of
 *  lith.theme.ts's `fonts` (family number → faces: static URI and the metadata read at build time). The host loads a family's files by URI the first time text uses it, decompresses WOFF / WOFF2 and registers them with the text backend; CSS-style matching picks the face. */
export function registerFontFamilies(spec: string): void {
  const error = getNativeHost().registerFontFamilies(spec);
  if (error !== "") throw new Error("lapis: " + error);
}

/** `iconOf("search")` is replaced by its IconId at compile time (packages/lapis-compiler/src/lith-macro.ts; the name must be a literal, an unknown
 *  name is TSS1062); reaching it at run time means the program was not built through that pass. Passes an icon through a property:
 *  `<Btn icon={iconOf("plus")} />` and `<icon icon={props.icon} />`. */
export function iconOf(name: string): IconId {
  if (atCaller) return iconOfMacro(name) as IconId;
  throw new Error("lapis: iconOf(\"" + name + "\") was not resolved at compile time");
}

/** Tests: FNV-1a of the icon's coverage mask at `size` px (the bytes the compositor puts in its atlas, with the bitmap's offset and
 *  size); 0 for an unknown icon. */
export function iconMaskChecksum(icon: IconId, size: number): number {
  return getNativeHost().iconChecksum(icon - 1, size);
}

/** Tests: the icon's coverage mask at `size` px as ASCII art (one line per row). */
export function iconArt(icon: IconId, size: number): string {
  return getNativeHost().iconArt(icon - 1, size);
}

/** Lay out the tree under `root` in a `width` × `height` viewport (only dirty subtrees are recomputed). */
export function layout(root: Node, width: number, height: number): void {
  getNativeHost().layout(live(root, "layout"), width, height);
}

class PrecomputedStyles implements StyleTable {
  lookup(s: string): number { return combineClasses(s); }
  calc(px: number, pct: number, vw: number, vh: number, rem: number): number {
    return getNativeHost().addCalc(px, pct, vw, vh, rem);
  }
}

// The macro is the only constructor of the incremental table. Keep the parser
// import type-only so a static build has no executable edge to its module.
class IncrementalStyles implements StyleTable {
  readonly session: StyleLookup;
  readonly cache: Map<string, number>;
  constructor(session: StyleLookup) {
    this.session = session;
    this.cache = getNativeSession().classCache;
  }

  calc(px: number, pct: number, vw: number, vh: number, rem: number): number {
    const id = getNativeHost().addCalc(px, pct, vw, vh, rem);
    if (this.session.inlineCalc([px, pct, vw, vh, rem]) !== id) {
      throw new Error("lapis: inconsistent inline calc index");
    }
    return id;
  }

  lookup(s: string): number {
    const current = getNativeSession();
    if (current.classCache !== this.cache) throw new Error("lapis: style session disposed");
    const session = this.session;
    const groups = session.groupCount();
    const attrs = current.predicates.length, states = current.stateIds.size;
    const cached = this.cache.get(s);
    if (cached !== undefined) return cached;
    const input = s;
    if (!current.exact.has(s)) {
      const accepted: string[] = [];
      for (const token of classTokens(s)) {
        if (current.words.has(token)) accepted.push(token);
        else unknownClass(token);
      }
      s = accepted.join(" ");
    }
    const id = session.resolve(s, registerStyles);
    if (groups !== session.groupCount()) registerGroupVariants(session.groupVariants());
    if (attrs !== session.attrVariants().length || states !== session.stateValues().length) registerAttrVariants(session.attrVariants().slice(), session.stateValues().slice());
    const font = session.takeFont();
    if (font) registerFont(font);
    this.cache.set(input, id);
    return id;
  }
}

const precomputed = new PrecomputedStyles();

export { registerSurfaceProgram } from "./native.js";

export function registerStyleSession(session: StyleLookup, coverage: () => string): void {
  const owner = getNativeSession();
  owner.readTables = coverage;
  publishTables(owner, session.initialTable());
  owner.styles = new IncrementalStyles(session);
}

/** The program's style table (generated at compile time by packages/lapis-compiler/src/style.ts; called by the generated code at startup). */
export function registerStyles(table: number[]): void {
  getNativeHost().registerStyles(table);
}

/** `styleOf("class literal")` is replaced by its StyleId at compile time (packages/lapis-compiler/src/lith-macro.ts); reaching it at run time
 *  means the program was not built through that pass. */
export function styleOf(classes: string): StyleId {
  if (atCaller) return styleOfMacro(classes) as StyleId;
  throw new Error("lapis: styleOf(\"" + classes + "\") was not resolved at compile time");
}

// ───────── Queries (scene generation, hit testing, tests) ─────────

export function isValid(node: Node): boolean {
  return getNativeSession().handleHost.valid(node);
}
export function parentOf(node: Node): Node {
  return getNativeSession().segments.parentOf(live(node, "parentOf"));
}
// Visual traversal omits structural anchors. MountHost uses the raw Rust chain.
function visibleSibling(node: Node): Node {
  const tree = getNativeHost();
  while (node && tree.kind(node) === MARKER) node = tree.nextSibling(node);
  return node;
}
export function firstChildOf(node: Node): Node {
  return visibleSibling(getNativeHost().firstChild(live(node, "firstChildOf")));
}
export function nextSiblingOf(node: Node): Node {
  return visibleSibling(getNativeHost().nextSibling(live(node, "nextSiblingOf")));
}
/** 0 for an invalid handle, else the ElementKind (5 = icon), or 4 for a text node. */
export function kindOf(node: Node): number {
  return getNativeSession().handleHost.kind(node);
}
/** The content of a text node ("" for an element). */
export function textOf(node: Node): string {
  return getNativeHost().nodeText(live(node, "textOf"));
}
/** Layout result: x, y relative to the parent's border box; w, h the border box. */
export function nodeX(node: Node): number {
  return getNativeHost().nodeBox(live(node, "nodeX"), 0);
}
export function nodeY(node: Node): number {
  return getNativeHost().nodeBox(live(node, "nodeY"), 1);
}
/** Per-line rects [x, y, w, h]* of an inline span or a text node in a rich paragraph (its own box coordinates). */
export function inlineRects(node: Node): number[] {
  return getNativeHost().inlineRects(live(node, "inlineRects"));
}
export function nodeW(node: Node): number {
  return getNativeHost().nodeBox(live(node, "nodeW"), 2);
}
export function nodeH(node: Node): number {
  return getNativeHost().nodeBox(live(node, "nodeH"), 3);
}
/** The content size (the scroll range of an overflow-y-auto container), at least the node's own size. */
export function contentW(node: Node): number {
  return getNativeHost().nodeBox(live(node, "contentW"), 4);
}
export function contentH(node: Node): number {
  return getNativeHost().nodeBox(live(node, "contentH"), 5);
}
/** Field `k` of the node's effective style, in the serialized order (crates/lapis/style-fields.json). */
export function styleField(node: Node, k: number): number {
  return getNativeHost().styleField(live(node, "styleField"), k);
}
/** The deepest node under (x, y) (root coordinates; scroll offsets not applied); 0 if none. */
export function hitTest(root: Node, x: number, y: number): Node {
  return getNativeHost().layoutHitTest(live(root, "hitTest"), x, y);
}
export function liveNodeCount(): number {
  return getNativeHost().liveCount();
}
// ───────── Class strings built at run time, attributes, state and environment ─────────
// Class caches and predicates belong to the current TS session.

/** Node states a style variant can key on (`active:`, `focus:`, `focus-visible:`; hover: is switched by dispatch, disabled: by the
 *  `disabled` attribute). */
export const enum NodeState {
  Active = 2,
  Focus = 4,
  FocusVisible = 8,
}

// The state word bits (S_* in crates/lapis/src/ui/style.rs) are written as numbers: module-level consts also enter every program's module init. 16 = disabled,
// -2048 = 0xfffff800 = the attribute predicate bits

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
}

/** The run-time class table (generated at compile time: every class name in the program's string literals, space-separated, with
 *  the StyleId of each; called by the generated code at startup). */
export function registerClasses(names: string, ids: number[]): void {
  const m = getNativeSession().classes;
  let k = 0;
  let i = 0;
  const n = names.length;
  while (i < n) {
    const j = names.indexOf(" ", i);
    const e = j < 0 ? n : j;
    if (e > i) {
      m.set(names.substring(i, e), ids[k]!);
      k++;
    }
    i = e + 1;
  }
}

/** The program's class literals with their compile-time StyleIds:
 *  they go straight into the cache of assembled strings, so a literal resolves to its StyleId without splitting or combining. The
 *  compiler's literal style is the same combine of the same classes, so the effective style does not change. */
export function registerClassLiterals(literals: string[], ids: number[]): void {
  const cache = getNativeSession().classCache;
  for (let k = 0; k < literals.length; k++) cache.set(literals[k]!, ids[k]!);
}

/** The theme's `focusRing` color (0xRRGGBBAA, light and dark) for the host default focus ring ( *  generated code, at startup, when lith.theme.ts defines colors.focusRing). */
export function registerFocusRing(light: number, dark: number): void {
  getNativeHost().setFocusRing(light, dark);
}

/** First state-word bit of the attribute predicates (style.ts ATTR_BIT0; bit 11 is window-inactive). */
const ATTR_BIT0 = 12;
/** Every attribute-predicate bit of the state word (style-fields.json S_ATTRS). */
const ATTR_MASK = -4096;

/**
 * The aria-* / data-* predicates the program's variants use (bit ATTR_BIT0 + k of the state word) and the data-[state=X] values (value
 * id k + 1; plan S6.2 (b)); generated code, at startup, and again when a run-time class string adds some. Each predicate is parsed here,
 * once, into PRED_BY_ATTR: row `attrId(name)` lists its bits and expected values, so an attribute update indexes one row
 * and parses nothing.
 */
export function registerAttrVariants(preds: string[], states: string[] = []): void {
  const session = getNativeSession();
  session.predicates = preds;
  const table = session.predicatesByAttr;
  table.length = 0;
  for (let k = 0; k < preds.length; k++) {
    const q = preds[k]!;
    const eq = q.indexOf("=");
    const id = attrId(eq < 0 ? q : q.substring(0, eq));
    while (table.length <= id) table.push(undefined);
    let row = table[id];
    if (row === undefined) { row = new AttributePredicates(); table[id] = row; }
    const bit = 1 << (ATTR_BIT0 + k);
    row.mask |= bit;
    row.bits.push(bit);
    row.values.push(eq < 0 ? null : q.substring(eq + 1));
  }
  session.stateIds.clear();
  for (let k = 0; k < states.length; k++) session.stateIds.set(states[k]!, k + 1);
  // Nodes that have their attributes already: a new predicate may be about any of them (the item a tick inside it asks for).
  for (const attrs of session.attrsBySlot) if (attrs !== undefined) applyAllPredicates(attrs);
}

/** The group-* / peer-* predicates the program's variants use (4 numbers each: kind, name bit, state bit, second-state bit; bit 8 + k of
 *  the second state word; generated code, at startup). */
export function registerGroupVariants(data: number[]): void {
  getNativeHost().registerGroups(data);
}

/** How a class outside the program's class table is handled at run time:
 *  `dev` (development build) warns once per distinct name and ignores it, otherwise (release) it is an error. The web side
 *  (`registerWebClasses`) does the same. Without this call the table behaves as in development. The mode is kept in the warned-names
 *  warning cache under a key no class token can be (it contains a space). */
export function registerClassMode(dev: boolean): void {
  getNativeSession().classWarnings.set(" release", dev ? 0 : 1);
}

/** Resolve a class string in source order using the table selected by the build. */
export function classStyle(s: string): StyleId {
  return (getNativeSession().styles ?? precomputed).lookup(s);
}

function classTokens(s: string): string[] {
  const tokens: string[] = [];
  const n = s.length;
  let i = 0;
  while (i < n) {
    while (i < n && isSpace(s.charCodeAt(i))) i++;
    if (i >= n) break;
    const b = i;
    while (i < n && !isSpace(s.charCodeAt(i))) i++;
    tokens.push(s.substring(b, i));
  }
  return tokens;
}

function unknownClass(tok: string): void {
  const warned = getNativeSession().classWarnings;
  if (warned.get(" release") === 1) throw new Error("lapis: unknown class '" + tok + "' (not a supported class, or not in any string literal of the program)");
  if (!warned.has(tok)) {
    warned.set(tok, 1);
    console.error("lapis: unknown class '" + tok + "' ignored (not a supported class, or not in any string literal of the program)");
  }
}

function combineClasses(s: string): number {
  const cache = getNativeSession().classCache;
  const hit = cache.get(s);
  if (hit !== undefined) return hit;
  const names = getNativeSession().classes;
  const ids: number[] = [];
  for (const tok of classTokens(s)) {
    const id = names.get(tok);
    if (id !== undefined) ids.push(id);
    else unknownClass(tok);
  }
  const r = ids.length === 0 ? 0 : ids.length === 1 ? ids[0]! : getNativeHost().combineStyles(ids);
  cache.set(s, r);
  return r;
}

/** The node's base style from a class string assembled at run time (JSX `class={expr}`; see classStyle). */
export function setClass(node: Node, s: string): void {
  trace?.("setClass", [node, s]);
  const h = live(node, "setClass");
  hostFor(h).setStyle(h, classStyle(s));
}

/** The node's base style from a literal class whose style id the program resolved once (classStyle in the module prologue,
 *  release): no lookup at the mount. */
export function setClassStyle(node: Node, literal: string, style: StyleId): void {
  trace?.("setClass", [node, literal]);
  hostFor(node).setStyle(live(node, "setClass"), style);
}

/** Set (`value` a string) or remove (`null`) an attribute: aria-*, data-*, role, tabindex, disabled, checked. aria-* / data-* drive the
 *  matching style variants; `disabled` drives disabled: / enabled: (and a disabled element does not receive clicks); `checked` drives
 *  checked:. */
export function setAttribute(node: Node, name: string, value: string | null): void {
  setAttributeId(node, attrId(name), value);
}

/** setAttribute by attribute id (attr-ids.ts): the node's attribute slot is found by id and only the predicate bits of this
 *  attribute (its PRED_BY_ATTR row) are recomputed. */
export function setAttributeId(node: Node, id: number, value: string | null): void {
  trace?.("setAttribute", [node, attrName(id), value]);
  const h = live(node, "setAttribute");
  const session = getNativeSession();
  const slot = slotOf(h);
  const a = session.attrsBySlot[slot];
  if ((a?.get(id) ?? null) === value) return;
  if (!a) session.attrsBySlot[slot] = new NodeAttributes(h, id, value!);
  else if (!a.ids && value === null) session.attrsBySlot[slot] = undefined;
  else a.update(id, value);
  // A recycled cell can have a new src before the next image pass.
  if (id === ATTR_SRC && session.handleHost.kind(h) === 6) {
    if (value === null) {
      session.clearImage(h);
      hostFor(h).setImage(h, 0, 0);
    } else hostFor(h).markImagePending(h);
  }
  if (id === ATTR_DISABLED) hostFor(h).setStateBits(h, 16, value === null ? (0) : (16));
  // checked: bit 1 of the second state word (H_CHECKED in uistyle.ts)
  if (id === ATTR_CHECKED) hostFor(h).setState2Bits(h, 2, value === null ? (0) : (2));
  applyPredicates(h, id, value);
}

/** The predicate bits of one attribute after it changed (PRED_BY_ATTR row; attributes no variant names cost one array read). */
function applyPredicates(h: number, id: number, value: string | null): void {
  const session = getNativeSession();
  if (id === ATTR_DATA_STATE) {
    const state = value === null ? 0 : session.stateIds.get(value);
    hostFor(h).setDataState(h, state === undefined ? 0 : state);
  }
  const row = session.predicatesByAttr[id];
  if (row === undefined) return;
  let bits = 0;
  if (value !== null) {
    for (let k = 0; k < row.bits.length; k++) {
      const want = row.values[k] ?? null;
      if (want === null || want === value) bits |= row.bits[k] ?? 0;
    }
  }
  hostFor(h).setStateBits(h, row.mask, bits);
}

/** Every predicate bit and the data-state value id of a node from all its attributes (the program's predicates changed). */
function applyAllPredicates(a: NodeAttributes): void {
  const session = getNativeSession(), h = a.node;
  let bits = 0, state = 0;
  for (let i = 0; i < (a.ids?.length ?? 1); i++) {
    const id = a.ids ? a.ids[i]! : a.id, value = a.values ? a.values[i]! : a.value;
    if (id === ATTR_DATA_STATE) state = session.stateIds.get(value) ?? 0;
    const row = session.predicatesByAttr[id];
    if (row === undefined) continue;
    for (let k = 0; k < row.bits.length; k++) {
      const want = row.values[k] ?? null;
      if (want === null || want === value) bits |= row.bits[k] ?? 0;
    }
  }
  hostFor(h).setDataState(h, state);
  hostFor(h).setStateBits(h, ATTR_MASK, bits);
}

/** The attribute's value, or null. */
export function getAttribute(node: Node, name: string): string | null {
  const cur = getNativeSession().attrsBySlot[slotOf(live(node, "getAttribute"))];
  if (cur === undefined) return null;
  return cur.get(attrId(name));
}

/** Switch a node state the style variants key on (focus: / focus-visible: are driven by the focus manager, active: by the pointer). */
export function setNodeState(node: Node, state: NodeState, on: boolean): void {
  hostFor(node).setStateBits(live(node, "setNodeState"), state, on ? state : (0));
}

/** The node's state word (states, attribute predicates and the environment bits; tests). */
export function nodeState(node: Node): number {
  return getNativeHost().stateBits(live(node, "nodeState"));
}

/** The node's second state word (focus-within, checked, structural bits, group-* / peer-* predicates, motion-reduce; tests). */
export function nodeState2(node: Node): number {
  return getNativeHost().stateBits2(live(node, "nodeState2"));
}

/** The user's / system's "reduce motion" setting (the host calls it when the setting changes): motion-reduce: / motion-safe: variants
 *  switch (every node's style is resolved again), and the compositor's transform animations
 *  (position, size, translate, scale, rotate, scroll) become instant while opacity and colors still animate (Motion's reducedMotion: "user"). */
export function setReducedMotion(on: boolean): void {
  getNativeHost().setUiReducedMotion(on);
  getNativeHost().setReducedMotion(getNativeHost().setMotionUser(on));
}
/** App-wide dark mode: dark: variants and the theme's semantic colors switch; every node's style is resolved again. */
export function setDarkMode(on: boolean): void {
  getNativeHost().setDark(on);
}
/** `window-inactive:` variants: the window is not the active / key window (WindowData.active false). */
export function setWindowActive(active: boolean): void {
  getNativeHost().setWindowInactive(!active);
}
export function isDarkMode(): boolean {
  return getNativeHost().isDark();
}

/**
 * The user's text-size multiplier: `rem` = 16 px × n (the Tailwind scales — spacing, text-*, rounded-*, max-w-* — are rem, so by
 * default the whole interface scales, as on the web); `px` stays. Clamped to [0.5, 3]. Every style is resolved again and
 * the tree laid out again, like dark mode.
 */
export function setFontScale(n: number): void {
  getNativeHost().setFontScale(n);
}
export function fontScale(): number {
  return getNativeHost().fontScale();
}
/**
 * Device pixels per logical pixel: `dpx` lengths (`border-hairline`, `h-[1dpx]`) are 1 / n px. The host sets it (1 without a
 * window and on Node); styles are resolved again and the tree laid out again when it changes.
 */
export function setScreenScale(n: number): void {
  getNativeHost().setScreenScale(n);
}
export function screenScale(): number {
  return getNativeHost().screenScale();
}

/** The viewport width the responsive variants (sm: md: lg: xl: 2xl:, max-*:) are evaluated against (the frame loop sets it). */
export function setViewport(width: number): void {
  getNativeHost().viewport(width);
}

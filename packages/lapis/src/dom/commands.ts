// Host commands: what lapis-compiler lowers a built-in JSX element to on native
// (dev and release alike). `<View class="row" data-state={s()} onClick={f}>…</View>` becomes
//
//   hostElement(KIND_VIEW, (n) => (setClass(n, "row"), attrEffect(n, ATTR_DATA_STATE, () => s()), listen(n, EV_CLICK, f), children(n, …)))
//
// with every kind, event, attribute and style property a number from command-ids.ts / attr-ids.ts / the style table: no props object,
// no ElementView, and a binding only for what the element writes. A binding whose first read tracks no signal (a literal, a module
// constant, a static field passed down) is written once and keeps no effect (bindingEffect). Not part of the public API; the Web host
// keeps its own JSX transform (lapis-compiler transform.ts).
import { ComponentView, ElementMount, Place, RenderView, attributeText, bindScrollAxis, bindStyles, warnReactiveEventProp, writeStyle } from '../runtime/runtime.js';
import { childPath, keyedPath } from '../signals/refresh.js';
import { styleTable } from '../generated/style-table.js';
import type { StyleProperty, StyleValue, CSSProperties } from '../styling/style.js';
import type { AnyMotionValue } from '../motion/values.js';
import { classText } from '../styling/class.js';
import type { ClassValue } from '../styling/class.js';
import type { InputFilter } from '../text-input/filters.js';
import type { ImageSource } from '../graphics/assets.js';
import type { Attachment } from '../runtime/attachments.js';
import type { Element, Event } from './dom-types.js';
import type { Child, Ref } from '../types.js';
import type { ElementKind } from '../host/protocol/contract.js';
import { Scope, bindingEffect, readStatic } from '../signals/core.js';
import { ELEMENT_KINDS, EVENT_PROPS, RETIRED_ELEMENT_KINDS } from './command-ids.js';
import {
  attrId, attrName, attrIsAria, ATTR_AUTO_CORRECT, ATTR_DISABLED, ATTR_HREF, ATTR_ID, ATTR_SPELL_CHECK, ATTR_TYPE, ATTR_VALUE,
} from './attr-ids.js';
import { isLayeredA11yAttr, writeBaseA11y } from '../a11y/attach.js';

/** Style property ids: the index of a property in the generated style table (the same order lapis-compiler numbers them in). */
const STYLE_NAMES = Object.keys(styleTable) as StyleProperty[];

/** A JSX attribute value the host stores as text. */
export type AttrValue = string | number | boolean | undefined;

/** The element under construction: the commands of one `hostElement` build write it. */
export class HostNode {
  readonly kind: ElementKind;
  /** What the mount steps after the build read (ElementView reads them from its props object). */
  id: string | undefined = undefined;
  type: string | undefined = undefined;
  controlled = false;
  href: string | undefined = undefined;
  disabled: boolean | undefined = undefined;
  content: Child = undefined;
  refTo: Ref<Element> | undefined = undefined;
  use: (() => Attachment<Element> | readonly Attachment<Element>[] | undefined) | undefined = undefined;
  focus: boolean | undefined = undefined;
  lastEvent: string | undefined = undefined;
  constructor(readonly m: ElementMount<unknown>, readonly classSite: ((make: () => void) => void) | undefined) { this.kind = m.kind; }
}

function noAttachments(): undefined { return undefined; }

class HostElementView extends RenderView {
  constructor(readonly kindId: number, readonly kind: ElementKind, readonly build: (n: HostNode) => void,
    readonly site: ((make: () => void) => void) | undefined, readonly classSite: ((make: () => void) => void) | undefined) { super(); }
  override mount<N>(place: Place<N>): void {
    const at = place as unknown as Place<unknown>;
    let node: unknown;
    const site = this.site;
    if (site === undefined) node = at.host.createElementId(this.kindId);
    else site((): void => { node = at.host.createElementId(this.kindId); });
    const m = new ElementMount(at, node, this.kind), n = new HostNode(m, this.classSite);
    const { tracked } = readStatic(() => this.build(n));
    if (tracked && n.lastEvent !== undefined) warnReactiveEventProp(n.lastEvent);
    m.identify(n.id, n.type, n.controlled);
    m.finish(n.content, n.refTo, n.use ?? noAttachments, () => n.focus);
  }
}

/** A built-in element (`kind` an index of ELEMENT_KINDS) built by `build`'s commands. */
export function hostElement(kind: number, build: (n: HostNode) => void): Child {
  return new HostElementView(kind, liveKind(kind), build, undefined, undefined);
}
/** A kind number's element kind; a retired kind (a tombstone) is an error. */
function liveKind(kind: number): ElementKind {
  const name = ELEMENT_KINDS[kind]!;
  if (RETIRED_ELEMENT_KINDS.includes(name)) throw new Error('lapis: element kind ' + name + ' is retired: use the headless Button of @lapisui/primitives, or "\\n" in a pre-line paragraph');
  return name as ElementKind;
}
/** (`lith dev --inspect` only): the node is created inside `site`, written at the element's JSX position, and a literal class
 *  is set inside `classSite`, written at the literal, so the inspector reads both creation sites. */
export function hostElementAt(kind: number, build: (n: HostNode) => void, site: (make: () => void) => void, classSite: (make: () => void) => void): Child {
  return new HostElementView(kind, liveKind(kind), build, site, classSite);
}

function writeAttr(n: HostNode, id: number, text: string | null): void {
  const m = n.m;
  if (isLayeredA11yAttr(id)) {
    writeBaseA11y(m.element, id, text);
    return;
  }
  m.place.host.setAttrId(m.node, id, text);
}
/** The text of a value: JSX attribute rules, except autoCorrect / spellCheck, whose booleans are "true" / "false". */
function attrTextOf(id: number, v: AttrValue): string | null {
  if ((id === ATTR_AUTO_CORRECT || id === ATTR_SPELL_CHECK) && typeof v === 'boolean') return String(v);
  return attributeText(attrName(id), v, attrIsAria(id));
}
/** What the mount steps read from attributes (identity, a link's action). */
function note(n: HostNode, id: number, v: AttrValue): void {
  if (id === ATTR_ID) n.id = v === undefined ? undefined : String(v);
  else if (id === ATTR_TYPE) n.type = v === undefined ? undefined : String(v);
  else if (id === ATTR_VALUE) n.controlled = n.controlled || v !== undefined;
  else if (id === ATTR_HREF) n.href = v === undefined ? undefined : String(v);
  else if (id === ATTR_DISABLED) n.disabled = v === undefined ? undefined : v === true || v === '' || v === 'true';
}

/** A static attribute: set once. */
export function setAttr(n: HostNode, attr: number, v: AttrValue): void {
  note(n, attr, v);
  if (attr === ATTR_HREF && n.kind !== 'link') return;
  const text = attrTextOf(attr, v);
  if (text !== null) writeAttr(n, attr, text);
}
/** A dynamic attribute: written when its text changes; no effect when the first read tracks nothing. */
export function attrEffect(n: HostNode, attr: number, read: () => AttrValue): void {
  // href is a link's attribute (ElementView binds it on links only)
  if (attr === ATTR_HREF && n.kind !== 'link') return;
  let previous: string | null = null;
  bindingEffect(() => {
    const v = read();
    note(n, attr, v);
    const text = attrTextOf(attr, v);
    if (text !== previous) { previous = text; writeAttr(n, attr, text); }
  });
}
/** An attribute whose name has no fixed id (a custom data-*): interned at the first mount. */
export function attrNamed(n: HostNode, name: string, read: () => AttrValue): void { attrEffect(n, attrId(name), read); }
/** `partAttributes` / `htmlAttributes` (MergedPartProps): named attribute readers. */
export function attrList(n: HostNode, list: readonly (readonly [string, () => string | number | boolean | undefined])[] | undefined): void {
  if (list !== undefined) for (const entry of list) attrEffect(n, attrId(entry[0]), entry[1]);
}
/** `filter` (text fields): pass rules directly to the host. */
export function filterEffect(n: HostNode, read: () => readonly InputFilter[] | undefined): void {
  const m = n.m;
  bindingEffect(() => m.place.host.setFilters(m.node, read() ?? []));
}
/** `<Image src>`: the host owns loading and cancellation. */
export function srcEffect(n: HostNode, read: () => ImageSource | undefined): void {
  const m = n.m;
  if (n.kind !== 'image') return;
  m.bindImage(read);
}

/** A literal `class`: set once (inside the literal's inspector site in `--inspect` builds). */
export function setClass(n: HostNode, literal: string): void {
  const m = n.m, site = n.classSite;
  if (site === undefined) m.place.host.setAttribute(m.node, 'class', literal);
  else site((): void => { m.place.host.setAttribute(m.node, 'class', literal); });
}
/** A literal `class` whose style id the module resolved once in its prologue (release: `const $S_… = classStyle("…")`). */
export function setClassStyle(n: HostNode, literal: string, style: number): void {
  const m = n.m;
  m.place.host.setClassStyle(m.node, literal, style);
}
/** A computed `class` (a string, array or falsy parts, class.ts). */
export function classEffect(n: HostNode, read: () => ClassValue): void {
  const m = n.m, site = n.classSite;
  let previous: string | null = null;
  bindingEffect(() => {
    const v = classText(read());
    const value = v === undefined ? null : v;
    if (value === previous) return;
    previous = value;
    if (site === undefined) m.place.host.setAttribute(m.node, 'class', value);
    else site((): void => { m.place.host.setAttribute(m.node, 'class', value); });
  });
}

/** One style property (`prop` its style-table index) of a style literal; a MotionValue binds on the compositor. */
export function styleEffect(n: HostNode, prop: number, read: () => StyleValue | AnyMotionValue): void {
  const m = n.m, property = STYLE_NAMES[prop]!, last = { value: undefined as StyleValue };
  bindingEffect(() => writeStyle(m.place, m.node, property, read(), last));
}
/** A static style property. */
export function setStyleProp(n: HostNode, prop: number, v: StyleValue | AnyMotionValue): void {
  const m = n.m;
  writeStyle(m.place, m.node, STYLE_NAMES[prop]!, v, { value: undefined });
}
/** `style={expr}` (not a literal): evaluates `read()` once per update, validates keys, and updates properties in table order. */
export function styleObject(n: HostNode, read: () => CSSProperties | undefined): void {
  bindStyles(n.m.place, n.m.node, read);
}

/** An event handler (`event` an index of COMMAND_EVENT_NAMES). */
export function listen(n: HostNode, event: number, fn: ((e: Event) => void) | undefined): void {
  n.lastEvent = EVENT_PROPS[event];
  if (fn === undefined) return;
  const m = n.m;
  m.place.host.listenId(m.node, event, fn);
}
/** `<Scroll scrollX={v}>` (axis 0) / scrollY (axis 1); quiet: the element has no onScroll (the container sends no scroll events). */
export function scrollAxis(n: HostNode, axis: number, read: () => AnyMotionValue | undefined, quiet: boolean): void {
  const m = n.m;
  bindingEffect(() => bindScrollAxis(m.place, m.node, axis, read(), quiet));
}
/** A link's default action, after the element's handlers (ElementView's order). */
export function behaviors(n: HostNode): void {
  const m = n.m;
  if (n.kind === 'link') m.linkAction(() => n.href, () => n.disabled);
}
export function ref(n: HostNode, r: Ref<Element> | undefined): void { n.refTo = r; }
export function attach(n: HostNode, read: () => Attachment<Element> | readonly Attachment<Element>[] | undefined): void { n.use = read; }
export function autofocus(n: HostNode, v: boolean | undefined): void { n.focus = v; }
/** The element's children (mounted after the build, like ElementView). */
export function children(n: HostNode, c: Child): void { n.content = c; }

/**
 * A component JSX site: `<Comp a={x}>…</Comp>` is `component(declaration, () => Comp({ …the keys it wrote… }))`, a direct
 * call that runs at the mount, in the component's own scope. `declaration` is the dev identity of the site that hot refresh and controls
 * restore key state by ("" in release and at an ambiguous unkeyed site).
 */
export function component(declaration: string, build: () => Child): Child {
  return new ComponentView<undefined>(build, undefined, declaration === '' ? undefined : childPath(declaration, ''));
}
/** A dev component site with a `key`: its string or number value joins the identity; `build` gets the key it passes on as a prop. */
export function componentKeyed<K>(declaration: string, key: K, build: (key: K) => Child): Child {
  const identity = typeof key === 'string' || typeof key === 'number' ? keyedPath(declaration, key) : undefined;
  return new ComponentView<K>(build, key, identity);
}

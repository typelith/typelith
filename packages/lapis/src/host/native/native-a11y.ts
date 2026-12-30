import { ListenerMaskBit, newEvent } from "../protocol/dispatch.js";
/**
 * The native host's accessibility: the same semantics core the testing host
 * uses (`../../a11y/`) reads the native host through `NativeSemanticsSource`; once a screen reader activated the platform adapter (or
 * `LITH_UI_A11Y=1`, or `accessibility().enable()`), every frame sends the changed records to Rust (`a11ySetSemantics`), which adds the
 * geometry and hands an AccessKit `TreeUpdate` to the main thread (`a11yCommit`). Screen-reader actions come back through the platform input
 * queue (kind 22) and run the same router as the testing host's `perform()`. Announcements go out after the frame's update.
 */
import type { ActionTarget, SemanticsSource } from '../../a11y/source.js';
import { Semantics } from '../../a11y/tree.js';
import type { AccessibleNode, SemanticsBatch } from '../../a11y/tree.js';
import { performAction } from '../../a11y/actions.js';
import type { A11yAction, A11yActionData } from '../../a11y/actions.js';
import { snapshot } from '../../a11y/query.js';
import type { Announcement } from '../../a11y/live.js';
import * as D from './session.js';
import * as I from '../input/input.js';
import * as S from '../input/scroll.js';
import { getNativeHost, getNativeSession } from './native.js';
import type { Segments } from '../protocol/segments.js';
import { SemanticsKind } from '../protocol/ui-commit.gen.js';

/** Action codes of kind 22 and of a record's Actions bits (index = code; same order as crates/lapis/src/ui/semantics.rs ACTIONS). */
export const ACTION_CODES: readonly A11yAction[] = ['click', 'focus', 'blur', 'expand', 'collapse', 'increment', 'decrement', 'setValue',
  'scrollIntoView', 'scrollUp', 'scrollDown', 'scrollLeft', 'scrollRight', 'setScrollOffset', 'scrollToPoint', 'showContextMenu',
  'setTextSelection', 'replaceSelectedText'];
/** The platform input kind of a screen-reader action. */
export const INPUT_A11Y_ACTION = 22;

/** What the semantics read from a NativeHost beyond the node layer (its own maps: scroll kinds, inputs, exits, modal blocking, hints). */
export interface NativeTree {
  /** The element kind the host created ('scroll' is a Rust View). */
  createdKind(node: number): string | undefined;
  /** Logical children (structural markers and the internal nodes of inputs left out). */
  semanticChildren(node: number): number[];
  inputValue(node: number): string;
  isExiting(node: number): boolean;
  isInert(node: number): boolean;
  /** Has pointer, click or key handlers. */
  interactive(node: number): boolean;
  hintOf(node: number, name: string): string | null;
  /** A screen reader's SetValue: a user edit replacing the whole value (input, change). */
  accessibilitySetValue(node: number, value: string): void;
  /** A screen reader's SetTextSelection (A1b): the field's caret / selection, as a program selection. */
  accessibilitySetSelection(node: number, anchor: number, focus: number): void;
  /** A screen reader's ReplaceSelectedText: the selection replaced as one user edit (input). */
  accessibilityReplaceSelection(node: number, text: string): void;
}

/** The native node layer as a semantics source and action target. */
export class NativeSemanticsSource implements SemanticsSource, ActionTarget {
  constructor(readonly tree: NativeTree, readonly windowRoot: () => number) {}
  root(): number { return this.windowRoot(); }
  kind(node: number): string {
    if (node === this.root()) return 'root';
    switch (D.kindOf(node)) {
      case 4: return '#text';
      case 2: return 'text';
      case 5: return 'icon';
      case 6: return 'image';
      case 7: return 'input';
      case 8: return 'textarea';
      // A <Path> is an image when it has an aria-label, decoration otherwise (a11y/roles.ts, a11y/tree.ts)
      case 10: return 'path';
      // <Svg> and its shapes follow the same rule (a11y/roles.ts matches 'svg' and the 'svg:' prefix)
      case 11: return 'svg';
      case 12: return 'svg:shape';
    }
    return this.tree.createdKind(node) === 'scroll' ? 'scroll' : 'view';
  }
  attr(node: number, name: string): string | null {
    if (!D.isValid(node) || D.kindOf(node) === 4) return null;
    // NativeHost.setAttribute stores tabIndex as tabindex (input.ts parses it)
    return D.getAttribute(node, name === 'tabIndex' ? 'tabindex' : name);
  }
  text(node: number): string { return D.isValid(node) && D.kindOf(node) === 4 ? D.textOf(node) : ''; }
  value(node: number): string { return this.tree.inputValue(node); }
  children(node: number): readonly number[] {
    if (!D.isValid(node)) return [];
    const k = D.kindOf(node);
    if (k === 4 || k === 7 || k === 8) return [];
    return this.tree.semanticChildren(node);
  }
  parent(node: number): number | null {
    if (node === this.root() || !D.isValid(node)) return null;
    const p = D.parentOf(node);
    return p === 0 ? null : p;
  }
  connected(node: number): boolean {
    const root = this.root();
    if (node <= 0 || root === 0) return false;
    for (let n = node; n !== 0 && D.isValid(n); n = D.parentOf(n)) if (n === root) return true;
    return false;
  }
  renderedHidden(node: number): boolean {
    if (!D.isValid(node) || D.kindOf(node) === 4) return false;
    if (this.tree.isExiting(node) || this.tree.isInert(node) || D.getAttribute(node, 'hidden') !== null) return true;
    // display: none (style field 1 = 2), visibility: hidden (field 128 = 1)
    return D.styleField(node, 1) === 2 || D.styleField(node, 128) === 1;
  }
  focusable(node: number): boolean { return D.isValid(node) && D.kindOf(node) !== 4 && I.isFocusable(node); }
  interactive(node: number): boolean { return this.tree.interactive(node); }
  focused(): number | null { const n = I.activeElement(); return n === 0 ? null : n; }
  byId(id: string): number | null {
    const find = (node: number): number | null => {
      if (D.kindOf(node) !== 4 && D.getAttribute(node, 'id') === id) return node;
      for (const child of this.children(node)) { const found = find(child); if (found !== null) return found; }
      return null;
    };
    const root = this.root();
    return root === 0 ? null : find(root);
  }
  hint(node: number, name: string): string | null { return this.tree.hintOf(node, name); }
  // ───── ActionTarget ─────
  reachable(node: number): boolean { return D.isValid(node) && !I.isBlocked(node); }
  dispatch(node: number, kind: 'click' | 'contextmenu' | 'keydown' | 'keyup', key: string): void {
    const ev = kind === 'click' ? ListenerMaskBit.Click : kind === 'contextmenu' ? ListenerMaskBit.ContextMenu : kind === 'keydown' ? ListenerMaskBit.KeyDown : ListenerMaskBit.KeyUp;
    const e = newEvent(ev, node, I.inputState().time, 0);
    // A screen reader's click has no pointer (detail 0); its context menu comes from the keyboard (button -1)
    if (kind === 'contextmenu') I.anchorContextMenu(e, node);
    if (key !== '') { e.key = key; e.code = I.codeOf(key); }
    I.dispatchEvent(ev, e, kind === 'click');
  }
  focus(node: number): void { I.focus(node, true); }
  blur(node: number): void { I.blur(node); }
  setValue(node: number, value: string): void { this.tree.accessibilitySetValue(node, value); }
  setSelection(node: number, anchor: number, focus: number): void { this.tree.accessibilitySetSelection(node, anchor, focus); }
  replaceSelection(node: number, text: string): void { this.tree.accessibilityReplaceSelection(node, text); }
  scrollIntoView(node: number): void { S.scrollIntoView(node, { block: 'nearest', inline: 'nearest' }); }
  viewport(node: number): { width: number; height: number } { return { width: D.nodeW(node), height: D.nodeH(node) }; }
  scrollBy(node: number, dx: number, dy: number): void { S.scrollBy(node, { left: dx, top: dy }); }
  scrollTo(node: number, x: number, y: number): void { S.scrollTo(node, { left: x, top: y }); }
}

// ───────── record encoding (SemanticsKind rows; read by crates/lapis/src/segments/semantics.rs) ─────────

// Codes of the enumerated values: the index, in the order of the tables of the same names in segments/semantics.rs
const CURRENT: readonly string[] = ['true', 'page', 'step', 'location', 'date', 'time'];
const ORIENTATION: readonly string[] = ['horizontal', 'vertical'];
const HAS_POPUP: readonly string[] = ['menu', 'listbox', 'tree', 'grid', 'dialog'];
function flags(r: AccessibleNode): number {
  let f = 0;
  if (r.hidden) f |= 1;
  if (r.disabled) f |= 2;
  if (r.focusable) f |= 4;
  if (r.modal) f |= 8;
  if (r.required) f |= 16;
  if (r.invalid) f |= 32;
  if (r.readonly) f |= 64;
  if (r.busy) f |= 128;
  if (r.multiselectable) f |= 256;
  if (r.multiline) f |= 512;
  if (r.selected !== null) { f |= 1024; if (r.selected) f |= 2048; }
  if (r.expanded !== null) { f |= 4096; if (r.expanded) f |= 8192; }
  return f;
}
/** One record; absent fields have no row, and values ARIA does not know (an orientation, a negative level) count as absent. */
export function sendRecord(out: Segments, r: AccessibleNode): void {
  const text = (kind: SemanticsKind, s: string | null): void => { if (s !== null) out.semanticText(kind, s); };
  const number = (kind: SemanticsKind, n: number | null): void => { if (n !== null) out.semantic(kind, n); };
  const count = (kind: SemanticsKind, n: number | null): void => { if (n !== null && n >= 0) out.semantic(kind, Math.floor(n)); };
  const tristate = (kind: SemanticsKind, v: boolean | 'mixed' | null): void => number(kind, v === null ? null : v === 'mixed' ? 2 : v ? 1 : 0);
  const nodes = (kind: SemanticsKind, ids: readonly number[]): void => { for (const id of ids) out.semantic(kind, id); };
  out.record(r.id, r.platformRole);
  text(SemanticsKind.Name, r.name || null);
  text(SemanticsKind.Description, r.description || null);
  text(SemanticsKind.Value, r.value);
  text(SemanticsKind.Placeholder, r.placeholder);
  text(SemanticsKind.KeyShortcuts, r.keyShortcuts || null);
  text(SemanticsKind.RoleDescription, r.roleDescription || null);
  text(SemanticsKind.AuthorId, r.authorId || null);
  number(SemanticsKind.Flags, flags(r) || null);
  tristate(SemanticsKind.Checked, r.checked);
  tristate(SemanticsKind.Pressed, r.pressed);
  count(SemanticsKind.Level, r.level);
  count(SemanticsKind.PositionInSet, r.posinset);
  count(SemanticsKind.SetSize, r.setsize);
  number(SemanticsKind.ValueNow, r.valueNow);
  number(SemanticsKind.ValueMin, r.valueMin);
  number(SemanticsKind.ValueMax, r.valueMax);
  if (r.current !== null) out.semantic(SemanticsKind.Current, Math.max(0, CURRENT.indexOf(r.current))); // unknown: "true" (ARIA)
  if (r.orientation !== null) count(SemanticsKind.Orientation, ORIENTATION.indexOf(r.orientation));
  if (r.hasPopup !== null) count(SemanticsKind.HasPopup, HAS_POPUP.indexOf(r.hasPopup));
  let actions = 0;
  for (const name of r.actions) actions |= 1 << ACTION_CODES.indexOf(name as A11yAction);
  number(SemanticsKind.Actions, actions || null);
  nodes(SemanticsKind.Controls, r.controls);
  nodes(SemanticsKind.DescribedBy, r.describedBy);
  nodes(SemanticsKind.Details, r.details);
  nodes(SemanticsKind.ErrorMessage, r.errorMessage.slice(0, 1));
  if (r.activeDescendant !== null) out.semantic(SemanticsKind.ActiveDescendant, r.activeDescendant);
  nodes(SemanticsKind.Children, r.children);
}

/** What a screen reader sees of the records, in the format of crates/lapis/src/ui/semantics.rs `Mirror::snapshot` (AccessKit roles,
 *  generic containers dropped with their children moved up, hidden subtrees left out): the TS half of the comparison. */
export function platformSnapshot(records: ReadonlyMap<number, AccessibleNode>, root: number, focus: number): string {
  let out = '';
  const line = (r: AccessibleNode): string => {
    let s = r.platformRole;
    const name = r.platformRole === 'Label' ? r.value ?? '' : r.name;
    if (name !== '') s += ' "' + name.split('"').join('\\"') + '"';
    const states: string[] = [];
    const t = r.checked ?? r.pressed;
    if (t !== null) states.push(t === 'mixed' ? 'mixed' : t ? 'on' : 'off');
    if (r.selected === true) states.push('selected');
    if (r.expanded !== null) states.push(r.expanded ? 'expanded' : 'collapsed');
    if (r.disabled) states.push('disabled');
    if (r.platformRole !== 'Label' && r.value !== null && r.value !== '') states.push('value=' + r.value);
    if (states.length > 0) s += ' [' + states.join(', ') + ']';
    return s;
  };
  const visit = (id: number, depth: number): void => {
    const r = records.get(id);
    if (r === undefined || r.hidden) return;
    const generic = r.platformRole === 'GenericContainer' && id !== root;
    if (!generic) out += '  '.repeat(depth) + '- ' + line(r) + (id === focus ? ' [focused]' : '') + '\n';
    for (const child of r.children) visit(child, generic ? depth : depth + 1);
  };
  visit(root, 0);
  return out;
}

// ───────── one per NativeHost ─────────


/** The accessibility of one native host (activated lazily). */
export class NativeAccessibility {
  semantics: Semantics | undefined;
  readonly source: NativeSemanticsSource;
  private disposed = false;
  private readonly session = getNativeSession();
  constructor(tree: NativeTree, private readonly clock: { now(): number; timer(fn: () => void, ms: number): number; cancelTimer(id: number): void }) {
    this.source = new NativeSemanticsSource(tree, (): number => I.inputState().root);
    this.session.accessibility.hosts.push(this);
  }
  /** Announcements made while the frame's update is on its way wait for it and follow it. */
  private announce(a: Announcement): void {
    const { held } = this.session.accessibility;
    if (held !== undefined) held.push(a);
    else this.session.compositor.a11yAnnounce(a.text, a.politeness === 'assertive');
  }
  /** Build the tree (the first batch is full). */
  activate(): void {
    if (this.semantics !== undefined || this.disposed || this.source.root() === 0) return;
    const sem = new Semantics(this.source, this.clock, (): void => {});
    sem.live.announcer.listen(a => this.announce(a));
    this.semantics = sem;
  }
  /** Frame end: send the changed records. */
  flush(): boolean {
    const batch = this.semantics?.flush();
    if (!batch) return false;
    send(batch, this.source.root());
    return true;
  }
  /** The records as they are now, between two frames: what changed goes out here, for the next frame's update. */
  records(): ReadonlyMap<number, AccessibleNode> {
    const state = this.session.accessibility, outstanding = state.held !== undefined;
    const ready = state.held ??= [];
    if (!this.flush() && !outstanding) {
      state.held = undefined;
      for (const a of ready) this.announce(a);
    }
    return this.semantics!.records();
  }
  /** Nobody wants the tree any more. */
  deactivate(): void {
    this.semantics?.dispose();
    this.semantics = undefined;
  }
  dispose(): void {
    this.disposed = true;
    this.deactivate();
    const { hosts } = this.session.accessibility, at = hosts.indexOf(this);
    if (at >= 0) hosts.splice(at, 1);
  }
}

function send(batch: SemanticsBatch, root: number): void {
  const channel = getNativeSession().segments;
  channel.beginSemantics(root, batch.focus, batch.full, batch.removed);
  for (const record of batch.changed) sendRecord(channel, record);
  channel.flushMutations();
}

/** The host whose window tree holds `node` (the first active one when `node` is 0). */
function hostOf(node: number): NativeAccessibility | undefined {
  for (const h of getNativeSession().accessibility.hosts) if (h.semantics !== undefined && (node === 0 || h.source.connected(node))) return h;
  return undefined;
}

/**
 * Called by the frame loop after layout, before the scene (host/app.ts): activate when a screen reader or the inspector asked for the
 * tree, and deactivate when the last of them left; send the changed records, let Rust add the geometry and hand the update to the platform, then the frame's announcements.
 */
export function a11yFrame(now: number): void {
  const state = getNativeSession().accessibility, { hosts } = state;
  if (hosts.length === 0) return;
  if (!getNativeHost().a11yWanted()) {
    for (const h of hosts) h.deactivate();
    return;
  }
  if (hosts[0]!.semantics === undefined) {
    // One window tree: the first host that can build it (later NativeHosts mounted into the same window are part of it)
    for (const h of hosts) { h.activate(); if (h.semantics !== undefined) break; }
  }
  const ready = state.held ??= [];
  try {
    for (const h of hosts) h.flush();
    getNativeHost().a11yCommit(now);
  } finally {
    state.held = undefined;
  }
  for (const a of ready) getNativeHost().a11yAnnounce(a.text, a.politeness === 'assertive');
}

/** A screen reader's action (platform input kind 22: id = node, code = action, a / b = coordinates, a selection's anchor / focus, or a = the SetValue / ReplaceSelectedText ticket). Runs the action router. */
export function a11yAction(node: number, code: number, a: number, b: number): void {
  const action = ACTION_CODES[code];
  if (action === undefined) return;
  const data: A11yActionData = {};
  if (action === 'setValue' || action === 'replaceSelectedText') {
    const value = getNativeHost().a11yTakeSetValue(node, a);
    if (value === undefined) return;
    data.value = value;
  } else if (action === 'setTextSelection') {
    data.anchor = a;
    data.focus = b;
  } else {
    data.x = a;
    data.y = b;
  }
  const h = hostOf(node);
  if (h === undefined) return;
  performAction(h.source, h.source, node, action, data);
}

/** Test and tool access to the native accessibility. */
export interface NativeAccessibilityInfo {
  /** The semantics are on (a screen reader activated them, LITH_UI_A11Y=1, or enable()). */
  readonly active: boolean;
  /** Turn the semantics on as a screen reader's first query would, with a headless AccessKit copy for `platformTree` (call before the
   *  frame that should build them). */
  enable(): void;
  /** The TS records as a screen reader sees them (AccessKit roles; the format of `platformTree`). */
  tree(): string;
  /** The TS records as an ARIA snapshot (`- role "name" [states]`, the testing host's accessibilityTree). */
  ariaTree(): string;
  /** The headless AccessKit copy built from the TreeUpdates Rust sent (`geometry`: with screen boxes in device pixels). */
  platformTree(geometry?: boolean): string;
  /** Run a screen-reader action through the action router (what kind 22 does). */
  perform(node: number, action: A11yAction, data?: A11yActionData): boolean;
  /** Announcements handed to the platform since the last call, one per line (`polite: …` / `assertive: …`). */
  announcements(): string;
}

export function accessibility(): NativeAccessibilityInfo {
  return {
    get active(): boolean { return hostOf(0) !== undefined; },
    enable(): void { getNativeHost().a11yMirror(true); getNativeHost().a11yEnable(); },
    tree(): string {
      const h = hostOf(0);
      if (h === undefined) return '';
      const records = h.records(), focused = h.source.focused();
      return platformSnapshot(records, h.source.root(), focused !== null && records.has(focused) ? focused : h.source.root());
    },
    ariaTree(): string {
      const h = hostOf(0);
      if (h === undefined) return '';
      return snapshot(h.records(), h.source.root(), {});
    },
    platformTree(geometry?: boolean): string { return getNativeHost().a11yDump(geometry === true); },
    perform(node: number, action: A11yAction, data?: A11yActionData): boolean {
      const h = hostOf(node);
      return h !== undefined && performAction(h.source, h.source, node, action, data ?? {});
    },
    announcements(): string { return getNativeHost().a11yAnnounced(); },
  };
}

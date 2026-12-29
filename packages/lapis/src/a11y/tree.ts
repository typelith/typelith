/**
 * The semantics tree: one record per element and per merged text run, computed from a
 * `SemanticsSource` by the rules of `roles.ts` / `name.ts`. `Semantics` keeps the records of an activated window, marks what host
 * changes make dirty, and turns them into at most one batch per frame (only the records that changed), plus the live-region
 * announcements of `live.ts`. The testing host queries fresh records; the native host (A1) sends the batches to Rust.
 */
import type { SemanticsClock, SemanticsSource } from './source.js';
import { accessibleDescription, accessibleName, collapse, idrefs, selfHidden, shownValue } from './name.js';
import type { NameSource } from './name.js';
import { checkable, clickable, implicitAtomic, implicitLive, nameFromContent, platformRole, presentationalChildren, ranged, resolveRole, textEntry, textLeaf } from './roles.js';
import { LiveRegions } from './live.js';
import { inlineContainer, memoized, runFrom, tokens, transparentSpan } from './inline.js';
import type { Announcement } from './live.js';

export type Checked = boolean | 'mixed';
/** One node of the semantics tree. `children` are the semantic children (elements and text runs, generic ones included: the platform
 *  filters those); presentational roles and static texts have none. */
export class AccessibleNode {
  role = 'generic'; platformRole = 'GenericContainer';
  name = ''; nameFrom: NameSource = 'none'; description = '';
  /** Static text, a text entry's value (passwords masked), or a range's aria-valuetext / aria-valuenow. */
  value: string | null = null;
  placeholder: string | null = null;
  hidden = false; disabled = false; focusable = false;
  checked: Checked | null = null; pressed: Checked | null = null; selected: boolean | null = null; expanded: boolean | null = null;
  modal = false; required = false; invalid = false; readonly = false; busy = false; multiselectable = false; multiline = false;
  level: number | null = null; posinset: number | null = null; setsize: number | null = null;
  valueNow: number | null = null; valueMin: number | null = null; valueMax: number | null = null;
  current: string | null = null; orientation: string | null = null; hasPopup: string | null = null;
  /** aria-live politeness of a live region ('off' included) and whether it is atomic. */
  live: string | null = null; atomic = false;
  controls: number[] = []; describedBy: number[] = []; details: number[] = []; errorMessage: number[] = []; activeDescendant: number | null = null;
  keyShortcuts: string | null = null; roleDescription: string | null = null; authorId: string | null = null;
  /** id references this record depends on (aria-labelledby / -describedby / -controls …), for dirty marking. */
  refs: string[] = [];
  actions: string[] = [];
  children: number[] = [];
  constructor(readonly id: number) {}
  /** Everything a platform node is built from, as one comparable string. */
  signature(): string {
    const list = (values: readonly number[]): string => values.join(',');
    return [this.role, this.platformRole, this.name, this.nameFrom, this.description, String(this.value), String(this.placeholder), this.hidden, this.disabled,
      this.focusable, String(this.checked), String(this.pressed), String(this.selected), String(this.expanded), this.modal, this.required, this.invalid,
      this.readonly, this.busy, this.multiselectable, this.multiline, String(this.level), String(this.posinset), String(this.setsize), String(this.valueNow),
      String(this.valueMin), String(this.valueMax), String(this.current), String(this.orientation), String(this.hasPopup), String(this.live), this.atomic,
      list(this.controls), list(this.describedBy), list(this.details), list(this.errorMessage), String(this.activeDescendant), String(this.keyShortcuts),
      String(this.roleDescription), String(this.authorId), this.refs.join(' '), this.actions.join(','), list(this.children)].join('\u0001');
  }
}

function number(value: string | null): number | null {
  if (value === null || collapse(value) === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function tristate(value: string | null): Checked | null { return value === null ? null : value === 'mixed' ? 'mixed' : value === 'true'; }
const LIST_ITEMS: readonly string[] = ['listitem', 'row', 'option', 'treeitem', 'article'];
const REFERENCES: readonly string[] = ['aria-labelledby', 'aria-describedby', 'aria-controls', 'aria-details', 'aria-errormessage', 'aria-activedescendant'];

/** Hidden by itself or by an ancestor (aria-hidden, not rendered, exiting, modal-blocked). */
export function hiddenInTree(src: SemanticsSource, node: number): boolean {
  for (let n: number | null = node; n !== null; n = src.parent(n)) if (selfHidden(src, n)) return true;
  return false;
}
/** Where a text node stands in its run (A run goes through transparent spans and breaks, up to the next element):
 *  whether it is the run's first text node (the run's id), and the run's collapsed text. */
function runInfo(src: SemanticsSource, node: number): { start: boolean; text: string } {
  const c = inlineContainer(src, node);
  if (c === null) return { start: true, text: collapse(src.text(node)) };
  const list = tokens(src, c);
  const k = list.findIndex(t => t.node === node);
  if (k < 0) return { start: false, text: '' };
  let j = k - 1;
  while (j >= 0 && list[j]!.kind !== 'element') { if (list[j]!.kind === 'text') return { start: false, text: '' }; j--; }
  return { start: true, text: collapse(runFrom(src, list, j + 1)) };
}
function runText(src: SemanticsSource, node: number): string { return runInfo(src, node).text; }
/** Whether `node` is a node of the tree: connected, not below a presentational role or a static text, and (text nodes) a non-empty run
 *  start. Transparent spans and breaks are not nodes (their text is in the run around them). */
export function inTree(src: SemanticsSource, node: number): boolean {
  if (!src.connected(node)) return false;
  const kind = src.kind(node);
  if (kind === '#text') {
    const c = inlineContainer(src, node);
    if (c === null || src.kind(c) === 'text' && resolveRole(src, c) === 'text') return false;
    const run = runInfo(src, node);
    if (!run.start || run.text === '') return false;
  } else if (transparentSpan(src, node)) return false;
  for (let n = src.parent(node); n !== null; n = src.parent(n)) {
    if (transparentSpan(src, n)) continue;
    const role = resolveRole(src, n);
    if (presentationalChildren(role) || role === 'text') return false;
  }
  return true;
}
function resolve(src: SemanticsSource, ids: string | null): number[] {
  const out: number[] = [];
  for (const id of idrefs(ids)) { const node = src.byId(id); if (node !== null) out.push(node); }
  return out;
}
/** The record of `node` (call only for nodes `inTree`). */
export function computeNode(src: SemanticsSource, node: number): AccessibleNode {
  const record = new AccessibleNode(node);
  const hidden = hiddenInTree(src, node);
  record.hidden = hidden;
  if (src.kind(node) === '#text') {
    record.role = 'text'; record.platformRole = 'Label';
    const text = runText(src, node);
    record.value = text; record.name = text; record.nameFrom = 'content';
    return record;
  }
  const kind = src.kind(node), role = resolveRole(src, node), a = (name: string): string | null => src.attr(node, name);
  record.role = role;
  record.multiline = kind === 'textarea' || a('aria-multiline') === 'true';
  record.platformRole = platformRole(role, kind === 'input' ? a('type') : null, record.multiline);
  // Decorative images: alt="" on Image, no aria-label on Icon or <Path>.
  if (kind === 'image' && a('alt') === '' && a('aria-label') === null) record.hidden = true;
  if ((kind === 'icon' || kind === 'path' || kind === 'svg' || kind.startsWith('svg:')) && collapse(a('aria-label') ?? '') === '') record.hidden = true;
  if (role === 'text') {
    const text = collapse(textLeaf(src, node) ? textOf(src, node) : '');
    record.value = text; record.name = text; record.nameFrom = 'content';
  } else {
    // Named even when hidden (queries with { hidden: true } and aria-labelledby need it; the platform drops hidden nodes anyway).
    const name = accessibleName(src, node, nameFromContent(role));
    record.name = name.name; record.nameFrom = name.from;
    record.description = accessibleDescription(src, node);
  }
  record.disabled = a('disabled') !== null || a('aria-disabled') === 'true';
  record.focusable = src.focusable(node);
  if (checkable(role)) record.checked = tristate(a('aria-checked')) ?? false;
  if (role === 'button') record.pressed = tristate(a('aria-pressed'));
  const selected = a('aria-selected');
  record.selected = selected !== null ? selected === 'true' : role === 'tab' || role === 'option' ? false : null;
  const expanded = a('aria-expanded');
  record.expanded = expanded === null ? null : expanded === 'true';
  const popup = a('aria-haspopup');
  record.hasPopup = popup === null || popup === 'false' ? null : popup === 'true' || popup === '' ? 'menu' : popup;
  record.level = number(a('aria-level')) ?? (role === 'heading' ? 2 : null);
  record.posinset = number(a('aria-posinset'));
  record.setsize = number(a('aria-setsize'));
  if (LIST_ITEMS.includes(role)) {
    const parent = src.parent(node);
    if (parent !== null) {
      if (record.posinset === null) record.posinset = number(src.hint(parent, 'aria-posinset'));
      if (record.setsize === null) record.setsize = number(src.hint(parent, 'aria-setsize'));
    }
  }
  record.modal = a('aria-modal') === 'true';
  record.required = a('aria-required') === 'true';
  const invalid = a('aria-invalid');
  record.invalid = invalid !== null && invalid !== 'false';
  record.readonly = a('readOnly') !== null || a('aria-readonly') === 'true';
  record.busy = a('aria-busy') === 'true';
  record.multiselectable = a('aria-multiselectable') === 'true';
  const current = a('aria-current');
  record.current = current === null || current === 'false' ? null : current === '' ? 'true' : current;
  record.orientation = a('aria-orientation') ?? (role === 'scrollview' ? (a('horizontal') !== null ? 'horizontal' : 'vertical') : null);
  record.valueNow = number(a('aria-valuenow')); record.valueMin = number(a('aria-valuemin')); record.valueMax = number(a('aria-valuemax'));
  if (kind === 'input' || kind === 'textarea') record.value = shownValue(src, node);
  else if (ranged(role) || role === 'progressbar' || role === 'meter') record.value = a('aria-valuetext') ?? (record.valueNow === null ? null : String(record.valueNow));
  record.placeholder = a('placeholder') ?? a('aria-placeholder');
  record.live = a('aria-live') ?? implicitLive(role);
  const atomic = a('aria-atomic');
  record.atomic = atomic !== null ? atomic === 'true' : implicitAtomic(role);
  record.controls = resolve(src, a('aria-controls')); record.describedBy = resolve(src, a('aria-describedby'));
  record.details = resolve(src, a('aria-details')); record.errorMessage = resolve(src, a('aria-errormessage'));
  const active = resolve(src, a('aria-activedescendant'));
  record.activeDescendant = active.length > 0 ? active[0]! : null;
  record.keyShortcuts = a('aria-keyshortcuts'); record.roleDescription = a('aria-roledescription'); record.authorId = a('id');
  for (const name of REFERENCES) for (const id of idrefs(a(name))) record.refs.push(id);
  record.actions = actionsOf(src, node, record);
  if (!presentationalChildren(role) && role !== 'text') record.children = semanticChildren(src, node);
  return record;
}
function textOf(src: SemanticsSource, node: number): string { return runFrom(src, tokens(src, node), 0); }
/** Element children and text-run starts (empty runs skipped); a paragraph's transparent spans are flattened into its runs. */
function semanticChildren(src: SemanticsSource, node: number): number[] {
  const out: number[] = [];
  const list = tokens(src, node);
  let begin = 0, started = false;
  for (let k = 0; k < list.length; k++) {
    const t = list[k]!;
    if (t.kind === 'element') { out.push(t.node); begin = k + 1; started = false; continue; }
    if (t.kind !== 'text' || started) continue;
    started = true;
    if (collapse(runFrom(src, list, begin)) !== '') out.push(t.node);
  }
  return out;
}
function actionsOf(src: SemanticsSource, node: number, record: AccessibleNode): string[] {
  const out: string[] = [];
  if (record.hidden || record.role === 'window') return out;
  const role = record.role;
  if (record.disabled) return out;
  if (record.focusable) out.push('focus');
  if (clickable(role) || textEntry(role)) out.push('click');
  if (record.expanded !== null) out.push(record.expanded ? 'collapse' : 'expand');
  if (ranged(role) && !record.readonly) out.push('increment', 'decrement');
  if (textEntry(role) && !record.readonly && (src.kind(node) === 'input' || src.kind(node) === 'textarea')) out.push('setValue');
  if (role === 'scrollview') {
    if (record.orientation === 'horizontal') out.push('scrollLeft', 'scrollRight'); else out.push('scrollUp', 'scrollDown');
    out.push('setScrollOffset');
  }
  for (let n = src.parent(node); n !== null; n = src.parent(n)) if (src.kind(n) === 'scroll') { out.push('scrollIntoView'); break; }
  return out;
}
/** Every record of the window's tree, fresh. */
export function buildTree(src: SemanticsSource): Map<number, AccessibleNode> {
  const out = new Map<number, AccessibleNode>();
  const visit = (node: number): void => {
    const record = computeNode(src, node);
    out.set(node, record);
    for (const child of record.children) visit(child);
  };
  visit(src.root());
  return out;
}

/** What one flush sends to a platform (A1): the changed records (all of them after activation), the removed ids and the focus. */
export interface SemanticsBatch {
  readonly full: boolean;
  readonly changed: readonly AccessibleNode[];
  readonly removed: readonly number[];
  readonly focus: number;
}
/**
 * The semantics of one window once activated (nothing is tracked before). Hosts report changes through the `*Changed` / `inserted` /
 * `removing` hooks; `flush()` (frame end) recomputes the dirty records, keeps the ones that changed and runs the live regions.
 */
export class Semantics {
  private readonly cache = new Map<number, AccessibleNode>();
  private readonly dirty = new Set<number>();
  private readonly gone = new Set<number>();
  // Noted per change and read once per flush: many changes to one long paragraph would otherwise each read all of it.
  private readonly families = new Set<number>();
  private readonly runs = new Set<number>();
  private readonly above = new Set<number>();
  private readonly referrers = new Map<string, Set<number>>();
  private full = true;
  private lastFocus = -1;
  private scheduled = false;
  private readonly listeners: ((batch: SemanticsBatch) => void)[] = [];
  readonly live: LiveRegions;
  constructor(readonly src: SemanticsSource, clock: SemanticsClock, private readonly schedule: (fn: () => void) => void) {
    this.live = new LiveRegions(src, clock);
    for (const [, record] of memoized(src, () => buildTree(src))) this.store(record);
  }
  /** Called with every batch a flush produces (the native host sends them to Rust, A1). */
  listen(listener: (batch: SemanticsBatch) => void): void { this.listeners.push(listener); }
  /** Announcements delivered so far. */
  announcements(): readonly Announcement[] { return this.live.announcer.delivered; }
  private store(record: AccessibleNode): void {
    const old = this.cache.get(record.id);
    if (old !== undefined) for (const id of old.refs) this.referrers.get(id)?.delete(record.id);
    this.cache.set(record.id, record);
    for (const id of record.refs) { let set = this.referrers.get(id); if (set === undefined) this.referrers.set(id, set = new Set<number>()); set.add(record.id); }
  }
  private drop(node: number): void {
    const old = this.cache.get(node);
    if (old === undefined) return;
    for (const id of old.refs) this.referrers.get(id)?.delete(node);
    this.cache.delete(node);
  }
  private wake(): void { if (!this.scheduled) { this.scheduled = true; this.schedule(() => { if (this.scheduled) this.flush(); }); } }
  private referenced(id: string | null): void {
    if (id === null) return;
    const set = this.referrers.get(id);
    if (set !== undefined) for (const node of set) this.dirty.add(node);
  }
  /** `node` changed in a way its ancestors' names may see: ancestors named from content, and every element referencing an ancestor-or-self by id. */
  private upward(node: number): void {
    for (let n: number | null = node; n !== null; n = this.src.parent(n)) {
      if (this.src.kind(n) === '#text') continue;
      if (n !== node) this.above.add(n);
      this.referenced(this.src.attr(n, 'id'));
    }
  }
  private subtree(node: number, ids = false): void {
    this.dirty.add(node);
    if (ids) this.identified(node);
    for (const child of this.src.children(node)) this.subtree(child, ids);
  }
  /** What `node`'s id stands for changes with it: the elements that reference it. */
  private identified(node: number): void { if (this.src.kind(node) !== '#text') this.referenced(this.src.attr(node, 'id')); }
  /** All children of `node` (text runs may have merged or split). */
  private siblings(node: number): void { this.families.add(node); }
  /** The runs of `node`'s inline container (they may merge, split or move their id). */
  private inline(node: number): void {
    const c = inlineContainer(this.src, node);
    if (c === null || !this.src.connected(c)) return;
    this.runs.add(c);
  }
  /** What the noted changes reach, as the tree stands now. */
  private expand(): void {
    // A noted node may be gone by now: it stays dirty, so that it is dropped, and nothing of it is read.
    for (const node of this.families) { this.dirty.add(node); if (this.src.connected(node)) for (const child of this.src.children(node)) this.dirty.add(child); }
    for (const node of this.runs) { this.dirty.add(node); if (this.src.connected(node)) for (const t of tokens(this.src, node)) this.dirty.add(t.node); }
    for (const node of this.above) if (this.src.connected(node) && nameFromContent(resolveRole(this.src, node))) this.dirty.add(node);
  }
  textChanged(node: number): void {
    const parent = this.src.parent(node);
    if (parent !== null) { this.siblings(parent); this.upward(parent); this.inline(node); }
    this.live.text(node);
    this.wake();
  }
  attributeChanged(node: number, name: string): void {
    if (name === 'id') { this.referenced(this.cache.get(node)?.authorId ?? null); this.referenced(this.src.attr(node, 'id')); }
    // Visibility, role and the attributes a parent reads for its children change the subtree.
    if (name === 'aria-hidden' || name === 'hidden' || name === 'role') this.subtree(node); else this.dirty.add(node);
    // a span's attributes decide whether it merges into the text around it
    if (this.src.kind(node) === 'text' || this.src.kind(node) === 'link') { this.subtree(node); this.inline(node); }
    this.upward(node);
    this.live.attribute(node, name);
    this.wake();
  }
  /** Visibility, exit, modal blocking or semantic hints of a subtree changed. */
  subtreeChanged(node: number): void { this.subtree(node); this.inline(node); this.upward(node); this.wake(); }
  /** `child` was inserted into `parent` (from `previous` when it moved). */
  inserted(parent: number, child: number, previous: number | null): void {
    if (previous !== null && previous !== parent) { this.siblings(previous); this.upward(previous); }
    this.siblings(parent); this.subtree(child, true); this.inline(child); this.upward(parent);
    this.live.inserted(child);
    this.wake();
  }
  /** `node` starts its exit (it stays in the host's tree, hidden, until removed): live regions see a removal now. */
  exiting(node: number): void { this.live.removing(node); }
  /** `node` is about to leave the tree. */
  removing(node: number): void {
    const parent = this.src.parent(node);
    const mark = (n: number): void => { this.gone.add(n); this.identified(n); for (const child of this.src.children(n)) mark(child); };
    mark(node);
    this.live.removing(node);
    this.inline(node);
    if (parent !== null) { this.siblings(parent); this.upward(parent); }
    this.wake();
  }
  /** Frame end: recompute what is dirty, return what changed (null when nothing did and focus stayed), run the live regions. */
  flush(): SemanticsBatch | null {
    this.scheduled = false;
    const changed: AccessibleNode[] = [], removed: number[] = [];
    const full = this.full;
    this.full = false;
    if (full) { for (const [, record] of this.cache) changed.push(record); }
    else memoized(this.src, () => {
      this.expand();
      for (const node of this.gone) this.dirty.add(node);
      for (const node of this.dirty) {
        if (!inTree(this.src, node)) { if (this.cache.has(node)) { this.drop(node); removed.push(node); } continue; }
        const record = computeNode(this.src, node), old = this.cache.get(node);
        if (old === undefined || old.signature() !== record.signature()) { this.store(record); changed.push(record); }
      }
    });
    this.dirty.clear(); this.gone.clear(); this.families.clear(); this.runs.clear(); this.above.clear();
    this.live.flush();
    const focused = this.src.focused(), focus = focused !== null && this.cache.has(focused) ? focused : this.src.root();
    if (!full && changed.length === 0 && removed.length === 0 && focus === this.lastFocus) return null;
    this.lastFocus = focus;
    const batch: SemanticsBatch = { full, changed, removed, focus };
    for (const listener of this.listeners) listener(batch);
    return batch;
  }
  /** The kept records (after `flush()`). */
  records(): ReadonlyMap<number, AccessibleNode> { return this.cache; }
  /** Differences between the kept records and a fresh build (empty when the incremental path is right). */
  verify(): string[] {
    this.flush();
    const fresh = buildTree(this.src), out: string[] = [];
    for (const [id, record] of fresh) { const kept = this.cache.get(id); if (kept === undefined) out.push('missing ' + id + ' ' + record.role); else if (kept.signature() !== record.signature()) out.push('stale ' + id + ' ' + record.role + ' "' + kept.name + '" → "' + record.name + '"'); }
    for (const [id, record] of this.cache) if (!fresh.has(id)) out.push('extra ' + id + ' ' + record.role);
    return out;
  }
  dispose(): void { this.scheduled = false; this.live.dispose(); }
}

/**
 * aria-live: which changes of a frame fall in a live region, the text to announce (atomic or the changed
 * nodes, aria-relevant, aria-busy), and the coalescing — assertive at frame end (last change of a region wins), polite per region after
 * 120 ms of quiet (at most 1 s of collecting), not repeating the region's previous announcement. A newly inserted region with content
 * is announced too (toasts and alerts; a known difference from browsers that only announce later changes of existing regions).
 */
import type { SemanticsClock, SemanticsSource } from './source.js';
import { contentText, idrefs, nodeText, selfHidden } from './name.js';
import { implicitAtomic, implicitLive, resolveRole } from './roles.js';

export type Politeness = 'polite' | 'assertive';
export interface Announcement { readonly text: string; readonly politeness: Politeness }
/** Quiet time before a polite announcement, and the longest a polite region collects changes. */
export const POLITE_QUIET_MS = 120;
export const POLITE_MAX_MS = 1000;

class Change {
  constructor(readonly kind: 'text' | 'add' | 'remove' | 'busy', readonly node: number, readonly region: number | null, readonly text: string) {}
}
class Pending {
  readonly nodes: number[] = [];
  readonly removed: string[] = [];
  self = false;
}
class Slot {
  constructor(public text: string, readonly first: number, public timer: number) {}
}
/** Delivers announcements: assertive ones when committed, polite ones on the host clock. */
export class Announcer {
  readonly delivered: Announcement[] = [];
  private readonly listeners: ((announcement: Announcement) => void)[] = [];
  private readonly assertive = new Map<number, string>();
  private readonly slots = new Map<number, Slot>();
  private readonly last = new Map<number, string>();
  constructor(private readonly clock: SemanticsClock) {}
  /** Called for each delivered announcement (the platform's announce, A1). */
  listen(listener: (announcement: Announcement) => void): void { this.listeners.push(listener); }
  queue(region: number, text: string, politeness: Politeness): void {
    if (politeness === 'assertive') { this.assertive.delete(region); this.assertive.set(region, text); return; }
    const now = this.clock.now(), slot = this.slots.get(region);
    if (slot !== undefined) this.clock.cancelTimer(slot.timer);
    const first = slot?.first ?? now, due = Math.max(0, Math.min(now + POLITE_QUIET_MS, first + POLITE_MAX_MS) - now);
    const next = new Slot(text, first, 0);
    this.slots.set(region, next);
    next.timer = this.clock.timer(() => { if (this.slots.get(region) === next) { this.slots.delete(region); this.deliver(region, next.text, 'polite'); } }, due);
  }
  /** Frame end: the assertive announcements of this frame. */
  commit(): void {
    const ready = [...this.assertive];
    this.assertive.clear();
    for (const [region, text] of ready) this.deliver(region, text, 'assertive');
  }
  private deliver(region: number, text: string, politeness: Politeness): void {
    if (politeness === 'polite' && this.last.get(region) === text) return;
    this.last.set(region, text);
    const announcement: Announcement = { text, politeness };
    this.delivered.push(announcement);
    for (const listener of this.listeners) listener(announcement);
  }
  /** A region that was emptied, or left the tree: the same text is news again. */
  forget(region: number): void { this.last.delete(region); }
  /** Drops what is remembered for regions that are gone. */
  prune(connected: (region: number) => boolean): void {
    for (const region of this.last.keys()) if (!connected(region)) this.last.delete(region);
  }
  dispose(): void { for (const [, slot] of this.slots) this.clock.cancelTimer(slot.timer); this.slots.clear(); this.assertive.clear(); this.last.clear(); }
}

/** The live regions of one window: changes are noted as the host reports them and turned into announcements at `flush()`. */
export class LiveRegions {
  readonly announcer: Announcer;
  private changes: Change[] = [];
  private readonly held = new Map<number, Pending>();
  constructor(private readonly src: SemanticsSource, clock: SemanticsClock) { this.announcer = new Announcer(clock); }
  /** The live region `node` is in (itself included): the nearest element with aria-live or a live role; aria-live="off" stops the search. */
  region(node: number): number | null {
    for (let n: number | null = node; n !== null; n = this.src.parent(n)) {
      const kind = this.src.kind(n);
      if (kind === '#text' || kind === 'root') continue;
      // Only a written role is live, and working out an implicit one can read all of a paragraph.
      if (this.src.attr(n, 'aria-live') !== null || this.src.attr(n, 'role') !== null && implicitLive(resolveRole(this.src, n)) !== null) return n;
    }
    return null;
  }
  private politeness(region: number): string { return this.src.attr(region, 'aria-live') ?? implicitLive(resolveRole(this.src, region)) ?? 'off'; }
  private atomic(region: number): boolean { const value = this.src.attr(region, 'aria-atomic'); return value !== null ? value === 'true' : implicitAtomic(resolveRole(this.src, region)); }
  private relevant(region: number, token: string): boolean {
    const tokens = idrefs(this.src.attr(region, 'aria-relevant') ?? 'additions text');
    return tokens.includes(token) || tokens.includes('all');
  }
  private hidden(node: number): boolean {
    for (let n: number | null = node; n !== null; n = this.src.parent(n)) if (selfHidden(this.src, n)) return true;
    return false;
  }
  text(node: number): void { this.changes.push(new Change('text', node, null, '')); }
  inserted(node: number): void { this.changes.push(new Change('add', node, null, '')); }
  removing(node: number): void {
    const parent = this.src.parent(node);
    const region = parent === null ? null : this.region(parent);
    // Every removal is noted, without text when it is not to be said: the region may be empty afterwards.
    if (region !== null) this.changes.push(new Change('remove', node, region, this.relevant(region, 'removals') && !this.hidden(node) ? nodeText(this.src, node) : ''));
  }
  attribute(node: number, name: string): void { if (name === 'aria-busy') this.changes.push(new Change('busy', node, node, '')); }
  flush(): void {
    const changes = this.changes;
    this.changes = [];
    const groups = new Map<number, Pending>();
    const group = (region: number): Pending => { let g = groups.get(region); if (g === undefined) groups.set(region, g = new Pending()); return g; };
    for (const change of changes) {
      if (change.kind === 'busy') {
        const held = this.held.get(change.node);
        if (held !== undefined && this.src.attr(change.node, 'aria-busy') !== 'true') {
          this.held.delete(change.node);
          const g = group(change.node);
          for (const node of held.nodes) g.nodes.push(node);
          for (const text of held.removed) g.removed.push(text);
          g.self = g.self || held.self;
        }
        continue;
      }
      if (change.kind === 'remove') { if (change.region !== null && this.src.connected(change.region)) group(change.region).removed.push(change.text); continue; }
      if (!this.src.connected(change.node)) continue;
      const region = this.region(change.node);
      if (region === null) continue;
      if (change.kind === 'add' && region === change.node) { group(region).self = true; continue; }
      if (!this.relevant(region, change.kind === 'add' ? 'additions' : 'text')) continue;
      group(region).nodes.push(change.node);
    }
    for (const [region, pending] of groups) {
      if (!this.src.connected(region) || this.hidden(region)) continue;
      if (this.src.attr(region, 'aria-busy') === 'true') {
        let held = this.held.get(region);
        if (held === undefined) this.held.set(region, held = new Pending());
        for (const node of pending.nodes) held.nodes.push(node);
        for (const text of pending.removed) held.removed.push(text);
        held.self = held.self || pending.self;
        continue;
      }
      const politeness = this.politeness(region);
      if (politeness !== 'polite' && politeness !== 'assertive') continue;
      const text = pending.self || this.atomic(region) ? contentText(this.src, region) : this.changed(pending);
      if (text !== '') this.announcer.queue(region, text, politeness);
      else if (contentText(this.src, region) === '') this.announcer.forget(region);
    }
    for (const region of this.held.keys()) if (!this.src.connected(region)) this.held.delete(region);
    this.announcer.prune(region => this.src.connected(region));
    this.announcer.commit();
  }
  /** The changed nodes' text in tree order (a node inside another changed node counts once), then the removed text. */
  private changed(pending: Pending): string {
    const unique = new Set(pending.nodes);
    const inside = (node: number): boolean => {
      for (let n = this.src.parent(node); n !== null; n = this.src.parent(n)) if (unique.has(n)) return true;
      return false;
    };
    const kept = [...unique].filter(node => !inside(node) && this.src.connected(node) && !this.hidden(node));
    kept.sort((a, b) => this.compare(a, b));
    const parts: string[] = [];
    for (const node of kept) { const text = nodeText(this.src, node); if (text !== '') parts.push(text); }
    for (const text of pending.removed) if (text !== '') parts.push(text);
    return parts.join(' ');
  }
  private path(node: number): number[] {
    const out: number[] = [];
    for (let n: number | null = node; n !== null; n = this.src.parent(n)) out.unshift(n);
    return out;
  }
  /** Tree order. */
  private compare(a: number, b: number): number {
    const pa = this.path(a), pb = this.path(b);
    let i = 0;
    while (i < pa.length && i < pb.length && pa[i] === pb[i]) i++;
    if (i === pa.length || i === pb.length) return pa.length - pb.length;
    const siblings = this.src.children(pa[i - 1]!);
    return siblings.indexOf(pa[i]!) - siblings.indexOf(pb[i]!);
  }
  dispose(): void { this.announcer.dispose(); this.changes = []; this.held.clear(); }
}

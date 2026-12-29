import { activates } from '../../a11y/roles.js';
/** The testing host as a semantics source and action target. */
import type { ActionTarget, SemanticsSource } from '../../a11y/source.js';
import { Semantics } from '../../a11y/tree.js';
import type { TestingHost } from './testing.js';

export class TestingSemanticsSource implements SemanticsSource, ActionTarget {
  constructor(readonly host: TestingHost) {}
  root(): number { return 0; }
  kind(node: number): string { return this.host.nodes[node]!.kind; }
  attr(node: number, name: string): string | null { return this.host.nodes[node]!.attributes.get(name) ?? null; }
  text(node: number): string { return this.host.nodes[node]!.content; }
  value(node: number): string { return this.host.nodes[node]!.value; }
  children(node: number): readonly number[] { return this.host.nodes[node]!.children; }
  parent(node: number): number | null { return this.host.nodes[node]!.parent; }
  connected(node: number): boolean { return this.host.connected(node); }
  renderedHidden(node: number): boolean {
    const n = this.host.nodes[node]!;
    return n.exiting || this.host.isInert(node) || n.attributes.has('hidden') || n.styles.display === 'none';
  }
  focusable(node: number): boolean {
    const n = this.host.nodes[node]!;
    if (n.attributes.has('disabled')) return false;
    const tab = n.attributes.get('tabIndex');
    if (tab !== undefined && tab !== '' && Number.isInteger(Number(tab))) return true;
    return n.kind === 'input' || n.kind === 'textarea' || n.kind === 'link' || activates(n.attributes.get('role') ?? '');
  }
  interactive(node: number): boolean { return this.host.events.interactive(node); }
  focused(): number | null { return this.host.active; }
  byId(id: string): number | null {
    const find = (node: number): number | null => {
      const n = this.host.nodes[node]!;
      if (n.attributes.get('id') === id) return node;
      for (const child of n.children) { const found = find(child); if (found !== null) return found; }
      return null;
    };
    return find(0);
  }
  hint(node: number, name: string): string | null { return this.host.hints.get(node)?.get(name) ?? null; }
  reachable(node: number): boolean { return !this.host.blocked(node); }
  dispatch(node: number, kind: 'click' | 'contextmenu' | 'keydown' | 'keyup', key: string): void { if (kind === 'contextmenu') this.host.fireMenuKey(node); else this.host.fire(node, kind, key); }
  focus(node: number): void { this.host.element(node).focus(); }
  blur(node: number): void { this.host.element(node).blur(); }
  setValue(node: number, value: string): void {
    // A user edit replacing the whole value (filters apply, beforeinput / input / selectionchange as for typing), then change.
    if (this.host.userEdit(node, 0, this.host.nodes[node]!.value.length, value, 'insertReplacementText')) this.host.fire(node, 'change');
  }
  scrollIntoView(node: number): void { this.host.element(node).scrollIntoView({ block: 'nearest' }); }
  viewport(node: number): { width: number; height: number } { const rect = this.host.measure(node); return { width: rect.width, height: rect.height }; }
  scrollBy(node: number, dx: number, dy: number): void { const n = this.host.nodes[node]!; n.scrollTo(n.scrollLeft + dx, n.scrollTop + dy); }
  scrollTo(node: number, x: number, y: number): void { this.host.nodes[node]!.scrollTo(x, y); }
}

/** The semantics of a testing host, activated on first use (the first semantic query turns them on). */
export function testingSemantics(host: TestingHost): { semantics: Semantics; source: TestingSemanticsSource } {
  let semantics = host.semantics;
  const source = host.semanticsSource ?? (host.semanticsSource = new TestingSemanticsSource(host));
  if (semantics === undefined) {
    semantics = new Semantics(source, { now: () => host.now(), timer: (fn, ms) => host.timer(fn, ms), cancelTimer: id => host.cancelTimer(id) }, fn => queueMicrotask(fn));
    host.semantics = semantics;
    semantics.flush();
  }
  return { semantics, source };
}

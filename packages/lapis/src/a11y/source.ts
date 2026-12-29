/**
 * What the semantics core reads from a host: the element tree, attributes, text, rendered visibility and
 * focus. The testing host implements it in TS (`host/testing/testing-a11y.ts`); the native host does in A1. Nodes are the host's numeric handles.
 */
export interface SemanticsSource {
  /** The window root. */
  root(): number;
  /** 'root', '#text' or an element kind ('view', 'text', 'link', 'image', 'icon', 'input', 'textarea', 'scroll', 'path'). */
  kind(node: number): string;
  attr(node: number, name: string): string | null;
  /** A text node's own text. */
  text(node: number): string;
  /** A text entry's current value. */
  value(node: number): string;
  children(node: number): readonly number[];
  parent(node: number): number | null;
  /** Still in the window's tree. */
  connected(node: number): boolean;
  /** Not rendered or not reachable by itself: display none, visibility hidden, the `hidden` attribute, exiting, or modal-blocked (inert).
   *  Ancestors are the core's business. */
  renderedHidden(node: number): boolean;
  /** Focusable by the focus manager (tabindex parsing, buttons and text entries, not disabled). */
  focusable(node: number): boolean;
  focused(): number | null;
  /** The connected element with this `id`. */
  byId(id: string): number | null;
  /** Semantic hints a component writes for the tree only (VirtualList's `aria-posinset` / `aria-setsize` of a row slot). */
  hint(node: number, name: string): string | null;
  /** The element has pointer, click or key handlers (such a span is its own node, not merged into the text around it).
   *  Absent: no handler information (spans merge by their attributes only). */
  interactive?(node: number): boolean;
}

/** What the action router does to a host. */
export interface ActionTarget {
  /** Alive and not inside a modal-blocked or exiting subtree. */
  reachable(node: number): boolean;
  /** Dispatch a synthesized event (no pointer events, focus does not move): click, contextmenu, keydown, keyup. */
  dispatch(node: number, kind: 'click' | 'contextmenu' | 'keydown' | 'keyup', key: string): void;
  focus(node: number): void;
  blur(node: number): void;
  /** Replace a text entry's value; fires input and change. */
  setValue(node: number, value: string): void;
  /** Set a text entry's selection (UTF-16 anchor / focus; a caret when equal). Hosts without an editor leave it out. */
  setSelection?(node: number, anchor: number, focus: number): void;
  /** Replace a text entry's selected text (a caret: insert) as one user edit; fires input. Hosts without an editor leave it out. */
  replaceSelection?(node: number, text: string): void;
  scrollIntoView(node: number): void;
  /** Viewport size of a scroll container. */
  viewport(node: number): { width: number; height: number };
  scrollBy(node: number, dx: number, dy: number): void;
  scrollTo(node: number, x: number, y: number): void;
}

/** The host clock the live-region coalescing runs on. */
export interface SemanticsClock {
  now(): number;
  timer(fn: () => void, ms: number): number;
  cancelTimer(id: number): void;
}

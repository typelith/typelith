/**
 * Rich text in the semantics tree. A paragraph — an outermost `Text`
 * or `Link` — holds inline content: text nodes, nested `Text` / `Link` (spans) and inline components (any other element).
 *
 * - A transparent span (a nested `Text` without role, aria-*, focusability or event handlers) is not a node: its text merges into the
 *   run around it, so `<Text>Hello <Text class="font-bold">world</Text>.</Text>` is one static text "Hello world.".
 * - Anything else splits the text: a `Link`, a span with a role or handlers, an inline component — each is its own node between two
 *   runs. A paragraph with such content is a `paragraph` node; with text only it stays the static text.
 *
 * The "tokens" of an inline container (a paragraph owner or a non-transparent span) are its content with the transparent spans
 * flattened out: text nodes, breaks and the elements that split runs. A run is a maximal sequence of text tokens; its id is its first
 * text node (as the runs of adjacent text nodes).
 */
import type { SemanticsSource } from './source.js';

/** Global aria-* that make a role="none" / "presentation" element keep its implicit role (ARIA presentational role conflict rule); a
 *  span with any of them is not transparent either. */
export const GLOBAL_ARIA: readonly string[] = ['aria-label', 'aria-labelledby', 'aria-describedby', 'aria-description', 'aria-live', 'aria-controls',
  'aria-details', 'aria-errormessage', 'aria-keyshortcuts', 'aria-roledescription', 'aria-busy', 'aria-current', 'aria-disabled', 'aria-invalid'];
/**
 * What has been worked out about a tree while it holds still. Asking each node of a long paragraph for its place reads the whole
 * paragraph, so a flush reads it once; between flushes the tree changes and nothing is kept.
 */
export class Memo { readonly tokens = new Map<number, Token[]>(); readonly roles = new Map<number, string>(); }
const memos = new WeakMap<SemanticsSource, Memo>();
export function memoOf(src: SemanticsSource): Memo | undefined { return memos.get(src); }
/** Runs `read`, which must not change the tree. */
export function memoized<T>(src: SemanticsSource, read: () => T): T {
  memos.set(src, new Memo());
  try { return read(); } finally { memos.delete(src); }
}
/** `Text` and `Link`: elements whose children are inline content. */
export function inlineKind(kind: string): boolean { return kind === 'text' || kind === 'link'; }
/** A nested `Text` / `Link` (its parent is a `Text` or `Link`): part of its parent's inline content. */
export function inlineSpan(src: SemanticsSource, node: number): boolean {
  const kind = src.kind(node);
  if (!inlineKind(kind)) return false;
  const parent = src.parent(node);
  return parent !== null && inlineKind(src.kind(parent));
}
/** A span that merges into the run around it: a nested `Text` with no role, aria-*, focusability or event handlers. */
export function transparentSpan(src: SemanticsSource, node: number): boolean {
  if (src.kind(node) !== 'text' || !inlineSpan(src, node)) return false;
  if (src.attr(node, 'role') !== null || src.attr(node, 'aria-hidden') !== null || src.focusable(node)) return false;
  for (const name of GLOBAL_ARIA) if (src.attr(node, name) !== null) return false;
  return !(src.interactive?.(node) ?? false);
}
/** The inline container a node's text belongs to: the nearest ancestor that is not a transparent span (null: none). */
export function inlineContainer(src: SemanticsSource, node: number): number | null {
  let p = src.parent(node);
  while (p !== null && transparentSpan(src, p)) p = src.parent(p);
  return p;
}
/** A token of an inline container: a text node, or an element that is its own node. */
export interface Token { readonly node: number; readonly kind: 'text' | 'element' }
/** The tokens of `node`'s children, transparent spans flattened (hidden ones contribute nothing). */
export function tokens(src: SemanticsSource, node: number): Token[] {
  const memo = memos.get(src), known = memo?.tokens.get(node);
  if (known !== undefined) return known;
  const out: Token[] = [];
  const walk = (n: number): void => {
    for (const child of src.children(n)) {
      const kind = src.kind(child);
      if (kind === '#text') out.push({ node: child, kind: 'text' });
      else if (transparentSpan(src, child)) { if (!src.renderedHidden(child)) walk(child); }
      else out.push({ node: child, kind: 'element' });
    }
  };
  walk(node);
  memo?.tokens.set(node, out);
  return out;
}
/** Text contributed by a text token. */
export function tokenText(src: SemanticsSource, t: Token): string { return src.text(t.node); }
/** Whether `node`'s content is text only (text nodes, transparent spans): then the container is itself one static text. */
export function flatText(src: SemanticsSource, node: number): boolean {
  for (const t of tokens(src, node)) if (t.kind === 'element') return false;
  return true;
}
/** The run of text starting at text token `k` (up to the next element), raw. */
export function runFrom(src: SemanticsSource, list: readonly Token[], k: number): string {
  let text = '';
  for (let i = k; i < list.length && list[i]!.kind !== 'element'; i++) text += tokenText(src, list[i]!);
  return text;
}

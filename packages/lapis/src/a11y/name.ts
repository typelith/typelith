/** Accessible names and descriptions. */
import type { SemanticsSource } from './source.js';
import { inlineSpan } from './inline.js';

function space(code: number): boolean { return code === 32 || code === 9 || code === 10 || code === 13 || code === 12; }
/** CSS white-space collapsing: runs of spaces, tabs and newlines become one space; leading and trailing ones go. */
export function collapse(text: string): string {
  let out = '', pending = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (space(code)) { pending = out.length > 0; continue; }
    if (pending) { out += ' '; pending = false; }
    out += text.charAt(i);
  }
  return out;
}
/** Hidden by itself (not looking at ancestors): aria-hidden="true" or not rendered. */
export function selfHidden(src: SemanticsSource, node: number): boolean {
  return src.kind(node) !== '#text' && (src.attr(node, 'aria-hidden') === 'true' || src.renderedHidden(node));
}
/** Space-separated id references. */
export function idrefs(value: string | null): string[] {
  const out: string[] = [];
  if (value === null) return out;
  let current = '';
  for (let i = 0; i <= value.length; i++) {
    if (i === value.length || space(value.charCodeAt(i))) { if (current !== '') out.push(current); current = ''; }
    else current += value.charAt(i);
  }
  return out;
}
/** Text of a subtree in tree order: text nodes as written, children's aria-label / alt / input values instead of their
 *  content, hidden children skipped (unless `includeHidden`, used under a hidden aria-labelledby target). Elements are separated by a
 *  space (Lapis elements are boxes); the result is collapsed. */
export function contentText(src: SemanticsSource, node: number, includeHidden = false): string {
  return collapse(gather(src, node, includeHidden));
}
function gather(src: SemanticsSource, node: number, includeHidden: boolean): string {
  let out = '';
  for (const child of src.children(node)) {
    const kind = src.kind(child);
    if (kind === '#text') { out += src.text(child); continue; }
    if (!includeHidden && selfHidden(src, child)) continue;
    // A nested Text / Link is inline (no separator, as an HTML span)
    if (inlineSpan(src, child)) { out += embedded(src, child, includeHidden); continue; }
    out += ' ' + embedded(src, child, includeHidden) + ' ';
  }
  return out;
}
/** A field's value as assistive technology gets it: a password is one bullet per character. */
export function shownValue(src: SemanticsSource, node: number): string {
  const value = src.value(node);
  if (src.attr(node, 'type') !== 'password') return value;
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xdc00 && code <= 0xdfff && i > 0) { const prev = value.charCodeAt(i - 1); if (prev >= 0xd800 && prev <= 0xdbff) continue; }
    out += '•';
  }
  return out;
}
/** A descendant's contribution to its ancestor's name. */
function embedded(src: SemanticsSource, node: number, includeHidden: boolean): string {
  const label = collapse(src.attr(node, 'aria-label') ?? '');
  if (label !== '') return label;
  const kind = src.kind(node);
  if (kind === 'image') return src.attr(node, 'alt') ?? '';
  if (kind === 'icon') return '';
  if (kind === 'input' || kind === 'textarea') return shownValue(src, node);
  return gather(src, node, includeHidden);
}
/** Text of the elements an aria-labelledby / aria-describedby lists (their aria-label, else their content; references
 *  are not followed again). */
export function referencedText(src: SemanticsSource, ids: string | null): string {
  const parts: string[] = [];
  for (const id of idrefs(ids)) {
    const target = src.byId(id);
    if (target === null) continue;
    const label = collapse(src.attr(target, 'aria-label') ?? '');
    const text = label !== '' ? label : src.kind(target) === '#text' ? collapse(src.text(target)) : collapse(embedded(src, target, selfHidden(src, target)));
    if (text !== '') parts.push(text);
  }
  return parts.join(' ');
}
/** Where a name came from (getByLabelText matches the non-content sources). */
export type NameSource = 'labelledby' | 'label' | 'alt' | 'placeholder' | 'content' | 'none';
export interface AccessibleName { readonly name: string; readonly from: NameSource }
/** The name of an element whose role is `role`; `contentNamed` tells whether the role is named from its content. */
export function accessibleName(src: SemanticsSource, node: number, contentNamed: boolean): AccessibleName {
  const labelledby = referencedText(src, src.attr(node, 'aria-labelledby'));
  if (labelledby !== '') return { name: labelledby, from: 'labelledby' };
  const label = collapse(src.attr(node, 'aria-label') ?? '');
  if (label !== '') return { name: label, from: 'label' };
  const kind = src.kind(node);
  if (kind === 'image') { const alt = collapse(src.attr(node, 'alt') ?? ''); if (alt !== '') return { name: alt, from: 'alt' }; }
  if (contentNamed) { const text = contentText(src, node); if (text !== '') return { name: text, from: 'content' }; }
  if (kind === 'input' || kind === 'textarea') {
    const placeholder = collapse(src.attr(node, 'placeholder') ?? src.attr(node, 'aria-placeholder') ?? '');
    if (placeholder !== '') return { name: placeholder, from: 'placeholder' };
  }
  return { name: '', from: 'none' };
}
/** The description: aria-describedby, else aria-description. */
export function accessibleDescription(src: SemanticsSource, node: number): string {
  const described = referencedText(src, src.attr(node, 'aria-describedby'));
  return described !== '' ? described : collapse(src.attr(node, 'aria-description') ?? '');
}
/** What a node contributes to a live announcement: a text node's text, an element's aria-label / alt / value or content. */
export function nodeText(src: SemanticsSource, node: number): string {
  return src.kind(node) === '#text' ? collapse(src.text(node)) : selfHidden(src, node) ? '' : collapse(embedded(src, node, false));
}

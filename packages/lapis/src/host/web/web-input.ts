// Web mapping of <Input> / <TextArea> text editing: attributes pass through with DOM names,
// events are the browser's (beforeinput cancelable, composition*, selectionchange), and the declarative `filter` rules run on beforeinput:
// a non-composing insert whose filtered result differs is cancelled and applied with setRangeText (plus an input event); during a
// composition nothing is done, and the committed text is corrected once after compositionend.
import { decodeFilters } from '../../text-input/filters.js';
import type { InputFilter } from '../../text-input/filters.js';
import { applyFilters } from '../../text-input/filter-engine.js';
import type { CompositionEvent, Event } from '../../dom/dom-types.js';

/** The DOM attribute for a Lapis text-field attribute; null when it is not one of the renames. */
export function webFieldAttribute(name: string, value: string | null): { name: string; value: string | null } | null {
  switch (name) {
    case 'inputMode': return { name: 'inputmode', value };
    case 'enterKeyHint': return { name: 'enterkeyhint', value };
    case 'autoComplete': return { name: 'autocomplete', value };
    case 'autoCapitalize': return { name: 'autocapitalize', value };
    case 'autoCorrect': return { name: 'autocorrect', value: value === null ? null : value === 'false' ? 'off' : 'on' };
    case 'spellCheck': return { name: 'spellcheck', value };
    case 'passwordRules': return { name: 'passwordrules', value };
  }
  return null;
}

/** What to do with a beforeinput under the filters. */
export type FilterDecision =
  | { readonly kind: 'pass' }
  | { readonly kind: 'block' }
  /** `restore` (after a composition): the text goes back to what it was before, and so does the selection. */
  | { readonly kind: 'replace' | 'restore'; readonly start: number; readonly end: number; readonly text: string; readonly caret: number };

const PASS: FilterDecision = { kind: 'pass' };

let segmenter: Intl.Segmenter | undefined;

function graphemeStep(s: string, at: number, forward: boolean): number {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const part = segmenter.segment(s).containing(forward ? at : at - 1);
  return part === undefined ? at : part.index + (forward ? part.segment.length : 0);
}

// Reconversion can replace text before the original caret. The event may include
// unchanged edges of that replacement, or provide no data at all.
function committedRange(before: string, after: string, data: string, caret: number): [number, number] {
  if (before === after) return [0, 0];
  let start = 0, end = after.length, oldEnd = before.length;
  while (start < end && start < oldEnd && before[start] === after[start]) start++;
  while (end > start && oldEnd > start && before[oldEnd - 1] === after[end - 1]) { end--; oldEnd--; }
  if (data && caret >= data.length && caret - data.length <= start && caret >= end &&
      after.slice(caret - data.length, caret) === data) {
    start = caret - data.length;
    end = caret;
  }
  // The unchanged edges can be inside a grapheme (modifier, combining
  // mark or ZWJ sequence). A deletion has no new cluster to validate.
  return start === end ? [start, end] : [graphemeStep(after, start + 1, false), graphemeStep(after, end - 1, true)];
}

/**
 * The pure part of input handling: for a beforeinput of `inputType` with `data` on a field holding `value` with selection [selStart, selEnd),
 * decide whether the browser may apply it, it is rejected, or it must be replaced by the filtered edit. Compositions always pass.
 */
export function filterBeforeInput(filters: readonly InputFilter[], value: string, selStart: number, selEnd: number, inputType: string, data: string | null, isComposing: boolean): FilterDecision {
  if (filters.length === 0 || isComposing || inputType === 'insertCompositionText') return PASS;
  const s = Math.max(0, Math.min(value.length, selStart)), e = Math.max(s, Math.min(value.length, selEnd));
  if (inputType.startsWith('insert')) {
    const text = inputType === 'insertLineBreak' || inputType === 'insertParagraph' ? '\n' : data ?? '';
    const r = applyFilters(filters, value, s, e, text, 0, false);
    if (r === null) return { kind: 'block' };
    if (r.start === s && r.end === e && r.text === text && r.caret === s + text.length) return PASS;
    return { kind: 'replace', start: r.start, end: r.end, text: r.text, caret: r.caret };
  }
  // Only a mask changes deletions (skipping literals); other rules never touch them.
  if ((inputType === 'deleteContentBackward' || inputType === 'deleteContentForward') && filters.some(f => f.kind === 'mask')) {
    const backward = inputType === 'deleteContentBackward';
    const a = s === e && backward ? graphemeStep(value, s, false) : s, b = s === e && !backward ? graphemeStep(value, e, true) : e;
    const r = applyFilters(filters, value, a, b, '', 0, backward);
    if (r === null) return { kind: 'block' };
    if (r.start === a && r.end === b && r.text.length === 0) return PASS;
    return { kind: 'replace', start: r.start, end: r.end, text: r.text, caret: r.caret };
  }
  return PASS;
}

/** The correction after compositionend, which wrote `value` with the committed text at [start, end) over `before`: the field gets what the
 *  same insertion would have made of `before` through the filters. When they take none of it, the composition is undone. */
export function filterCommitted(filters: readonly InputFilter[], before: string, value: string, start: number, end: number): FilterDecision {
  if (filters.length === 0 || end <= start) return PASS;
  const r = applyFilters(filters, before, start, before.length - (value.length - end), value.substring(start, end), 0, false);
  const next = r === null ? before : before.substring(0, r.start) + r.text + before.substring(r.end);
  if (next === value) return PASS;
  let a = 0, b = value.length, c = next.length;
  while (a < b && a < c && value[a] === next[a]) a++;
  while (b > a && c > a && value[b - 1] === next[c - 1]) { b--; c--; }
  return { kind: r === null ? 'restore' : 'replace', start: a, end: b, text: next.substring(a, c), caret: r === null ? start : r.caret };
}

type Direction = 'forward' | 'backward' | 'none';
/** A field when a composition starts. */
interface Composed { readonly value: string; readonly start: number; readonly end: number; readonly direction: Direction }
interface FieldNode {
  value: string; selectionStart: number | null; selectionEnd: number | null; readonly selectionDirection?: Direction | null;
  setRangeText(text: string, start: number, end: number, mode: string): void;
  setSelectionRange(start: number, end: number, direction?: Direction): void;
  addEventListener(name: string, fn: (e: Event) => void): void;
  dispatchEvent?(e: unknown): boolean;
}
type BrowserInputEvent = Event & { inputType?: string; data?: string | null; isComposing?: boolean };

function apply(node: FieldNode, d: { start: number; end: number; text: string; caret: number }, inputType: string, back?: Composed): void {
  node.setRangeText(d.text, d.start, d.end, 'end');
  if (back) node.setSelectionRange(back.start, back.end, back.direction); else node.setSelectionRange(d.caret, d.caret);
  const g = globalThis as { InputEvent?: new (t: string, i: object) => unknown; Event?: new (t: string, i: object) => unknown };
  const Ctor = g.InputEvent ?? g.Event;
  if (Ctor !== undefined && node.dispatchEvent) {
    const ev = new Ctor('input', { bubbles: true, inputType, data: d.text }) as object;
    if (!('inputType' in ev)) Object.defineProperty(ev, 'inputType', { value: inputType });
    if (!('data' in ev)) Object.defineProperty(ev, 'data', { value: d.text });
    node.dispatchEvent(ev);
  }
}

/** Per-field filter state on the Web: the rules (re-read on every attribute change) and the composition start. */
export class WebFieldFilters {
  private readonly rules = new WeakMap<object, readonly InputFilter[]>();
  private readonly installed = new WeakSet<object>();
  private readonly composing = new WeakMap<object, Composed>();
  set(node: object, spec: readonly InputFilter[] | string | null): void {
    this.rules.set(node, typeof spec === 'string' ? decodeFilters(spec) : spec ?? []);
    if (this.installed.has(node)) return;
    this.installed.add(node);
    const field = node as FieldNode;
    field.addEventListener('beforeinput', (e: Event) => {
      const ev = e as BrowserInputEvent;
      if (ev.defaultPrevented) return;
      const d = filterBeforeInput(this.rules.get(node) ?? [], field.value, field.selectionStart ?? 0, field.selectionEnd ?? 0, ev.inputType ?? '', ev.data ?? null, ev.isComposing === true);
      if (d.kind === 'pass') return;
      ev.preventDefault();
      if (d.kind === 'replace') apply(field, d, ev.inputType ?? 'insertText');
    });
    field.addEventListener('compositionstart', () => {
      this.composing.set(node, { value: field.value, start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0, direction: field.selectionDirection ?? 'none' });
    });
    field.addEventListener('compositionend', (e: Event) => {
      const before = this.composing.get(node);
      this.composing.delete(node);
      if (before === undefined) return;
      const [start, end] = committedRange(before.value, field.value, (e as CompositionEvent).data, field.selectionEnd ?? field.value.length);
      const d = filterCommitted(this.rules.get(node) ?? [], before.value, field.value, start, end);
      if (d.kind === 'replace') apply(field, d, 'insertCompositionText');
      else if (d.kind === 'restore') apply(field, d, 'insertCompositionText', before);
    });
  }
}

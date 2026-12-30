/** #mask, native entry: the pipeline after each non-composing input, written back only over the value it read. */
import { defer } from '@lapisui/core/signals';
import type { Element, Event, InputElement, InputEvent } from '@lapisui/core';
import type { MaskElementState, MaskOptions } from './mask.js';
import { applyMask } from './mask-core.js';

export function startMask(element: Element, options: MaskOptions): void {
  const input = element as InputElement;
  const read = (): MaskElementState => ({ value: input.value, selection: [input.selectionStart ?? input.value.length, input.selectionEnd ?? input.value.length] });
  let base = applyMask(options, { value: '', selection: [0, 0] }, read());
  if (base.value !== input.value) { input.value = base.value; input.setSelectionRange(base.selection[0], base.selection[1]); }
  const sync = (): void => { base = read(); };
  const onInput = (event: Event): void => {
    if ((event as InputEvent).isComposing) return; // never rewrite an active composition; the commit's input runs the pipeline
    const seen = read(), next = applyMask(options, base, seen);
    // Reconcile against the revision we read: if the field already moved on (another edit applied meanwhile), drop this result.
    if (input.value !== seen.value) { base = read(); return; }
    if (next.value !== seen.value) input.value = next.value;
    if (next.value !== seen.value || next.selection[0] !== seen.selection[0] || next.selection[1] !== seen.selection[1]) input.setSelectionRange(next.selection[0], next.selection[1]);
    base = next;
  };
  element.addEventListener('input', onInput);
  element.addEventListener('selectionchange', sync);
  element.addEventListener('focus', sync);
  defer(() => { element.removeEventListener('input', onInput); element.removeEventListener('selectionchange', sync); element.removeEventListener('focus', sync); });
}

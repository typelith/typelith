/**
 * `focusWithin({...})`: the bubbling focus events of a subtree (`focusin` / `focusout`), and `onChange(within)` once when
 * focus enters or leaves the whole subtree — a move between two nodes inside it (judged by `relatedTarget`) reports nothing.
 */
import { defer, Scope } from '../signals/core.js';
import { leaving } from '../runtime/attachments.js';
import type { Element, Event, FocusEvent } from '../dom/dom-types.js';
import type { Attachment } from '../runtime/attachments.js';

export interface FocusWithinOptions {
  /** Bubbles: any node of the subtree got focus. */
  onFocusIn?: ((event: FocusEvent) => void) | undefined;
  onFocusOut?: ((event: FocusEvent) => void) | undefined;
  /** Focus entered (true) or left (false) the subtree. */
  onChange?: ((within: boolean) => void) | undefined;
}

export function focusWithin<E extends Element = Element>(options: FocusWithinOptions): Attachment<E> {
  return (element: E): void => {
    const onIn = options.onFocusIn, onOut = options.onFocusOut, change = options.onChange;
    const inside = (other: Element | null): boolean => other !== null && element.contains(other);
    const focusIn = (event: Event): void => {
      const focus = event as FocusEvent;
      if (onIn !== undefined) onIn(focus);
      if (change !== undefined && !inside(focus.relatedTarget)) change(true);
    };
    const focusOut = (event: Event): void => {
      const focus = event as FocusEvent;
      if (onOut !== undefined) onOut(focus);
      if (change !== undefined && !inside(focus.relatedTarget)) change(false);
    };
    element.addEventListener('focusin', focusIn);
    element.addEventListener('focusout', focusOut);
    // Keep reporting focus leaving a removed subtree while the render is still live.
    const own = Scope.current();
    defer(() => { if (!leaving(own)) { element.removeEventListener('focusin', focusIn); element.removeEventListener('focusout', focusOut); } });
  };
}

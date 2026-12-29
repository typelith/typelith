/**
 * `contextMenu({ onOpen })`: one entry for every way to ask for an element's context menu — the
 * secondary mouse button, a touch or pen long press, the ContextMenu key / Shift+F10 and the screen reader's "show menu" action (the hosts
 * dispatch the last two as a `contextmenu` event with `button === -1`). What opens is the caller's: `popupMenu(items, at)` of
 * `@lapisui/primitives` (a native menu where the host has one, R2), or any layer of its own.
 */
import { defer, Scope } from '../signals/core.js';
import { leaving } from '../runtime/attachments.js';
import type { Element, Event, MouseEvent, PointerEvent } from '../dom/dom-types.js';
import type { Attachment } from '../runtime/attachments.js';
import { menuPress } from './gestures.js';

export type ContextSource = 'mouse' | 'touch' | 'keyboard';
/** Where the menu was asked for, in window points: the pointer (mouse, touch) or the centre of the element's border box (keyboard). */
export interface ContextPoint { readonly x: number; readonly y: number; readonly source: ContextSource; readonly event: Event }
export interface ContextMenuOptions {
  onOpen: (point: ContextPoint) => void;
  /** The touch long press, default 500 ms; moving more than 8 px cancels it. */
  longPressMs?: number | undefined;
}

export function contextMenu<E extends Element = Element>(options: ContextMenuOptions): Attachment<E> {
  return (element: E): void => {
    const open = options.onOpen;
    // The long press swallows its pointer's pointerup and click, so the release does not activate (and close) what just opened.
    const hub = menuPress(element, (event: PointerEvent): void => open({ x: event.clientX, y: event.clientY, source: 'touch', event }), options.longPressMs ?? 500);
    const listener = (event: Event): void => {
      // Never the browser's own menu.
      event.preventDefault();
      // A browser that sends contextmenu for a touch long press too (Android Chrome): that press opened the menu already.
      const mouse = event as MouseEvent;
      const echo = hub.longPointer !== undefined && mouse.button !== -1;
      hub.longPointer = undefined;
      if (echo) return;
      if (mouse.button === -1) {
        const box = element.getBoundingClientRect();
        open({ x: box.left + box.width / 2, y: box.top + box.height / 2, source: 'keyboard', event });
      } else open({ x: mouse.clientX, y: mouse.clientY, source: 'mouse', event });
    };
    element.addEventListener('contextmenu', listener);
    const own = Scope.current();
    defer(() => { if (!leaving(own)) element.removeEventListener('contextmenu', listener); });
  };
}

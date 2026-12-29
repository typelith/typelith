/**
 * `avoidKeyboard(mode)`: the native compositor keeps the element clear of the on-screen keyboard — 'dock' moves
 * it above the keyboard (a bottom bar), 'scroll' keeps the focused caret inside it visible. Hosts without a keyboard compositor slot
 * (the Web) ignore the attribute. Not reactive.
 */
import { defer, Scope } from '../signals/core.js';
import { leaving } from '../runtime/attachments.js';
import type { Element } from '../dom/dom-types.js';
import type { Attachment } from '../runtime/attachments.js';
import { getElementBinding } from '../runtime/runtime.js';
import { ATTR_KEYBOARD_AVOIDANCE } from '../dom/attr-ids.js';

export function avoidKeyboard<E extends Element = Element>(mode: 'dock' | 'scroll'): Attachment<E> {
  return (element: E): void => {
    const { host, node } = getElementBinding(element);
    host.setAttrId(node, ATTR_KEYBOARD_AVOIDANCE, mode);
    const own = Scope.current();
    defer(() => { if (!leaving(own)) host.setAttrId(node, ATTR_KEYBOARD_AVOIDANCE, null); });
  };
}

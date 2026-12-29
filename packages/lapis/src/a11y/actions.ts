/**
 * The action router: what a screen reader's action does in TS. The testing host's `perform()` and the
 * native host's platform input (kind 22, A1) both call `performAction`, so "VoiceOver pressed it" runs the same code in tests and apps.
 */
import type { ActionTarget, SemanticsSource } from './source.js';
import { computeNode, inTree } from './tree.js';
import { textEntry } from './roles.js';

export type A11yAction = 'click' | 'focus' | 'blur' | 'expand' | 'collapse' | 'increment' | 'decrement' | 'setValue' | 'scrollIntoView'
  | 'scrollUp' | 'scrollDown' | 'scrollLeft' | 'scrollRight' | 'setScrollOffset' | 'scrollToPoint' | 'showContextMenu' | 'setTextSelection'
  | 'replaceSelectedText';
/** `anchor` / `focus`: a text entry's selection in UTF-16 offsets (setTextSelection, A1b). */
export interface A11yActionData { value?: string; x?: number; y?: number; anchor?: number; focus?: number }
/** Share of the viewport a page scroll moves. */
export const PAGE_SCROLL = 0.8;

/** Run `action` on `node`. Returns false when it was dropped: the node is gone, modal-blocked, hidden or disabled (Focus included, as in
 *  browsers), or the action does not apply to it. */
export function performAction(src: SemanticsSource, target: ActionTarget, node: number, action: A11yAction, data: A11yActionData = {}): boolean {
  if (!src.connected(node) || !target.reachable(node) || !inTree(src, node)) return false;
  const record = computeNode(src, node);
  if (record.hidden || record.disabled) return false;
  const role = record.role, entry = textEntry(role) && (src.kind(node) === 'input' || src.kind(node) === 'textarea');
  switch (action) {
    case 'click':
      // Text entries are focused, not clicked.
      if (entry) target.focus(node); else target.dispatch(node, 'click', '');
      return true;
    case 'focus': if (!record.focusable) return false; target.focus(node); return true;
    case 'blur': target.blur(node); return true;
    case 'expand': case 'collapse':
      if (record.expanded === null || record.expanded === (action === 'expand')) return false;
      target.dispatch(node, 'click', '');
      return true;
    case 'increment': case 'decrement': {
      const horizontal = record.orientation === 'horizontal';
      const key = action === 'increment' ? (horizontal ? 'ArrowRight' : 'ArrowUp') : (horizontal ? 'ArrowLeft' : 'ArrowDown');
      if (record.focusable) target.focus(node);
      target.dispatch(node, 'keydown', key); target.dispatch(node, 'keyup', key);
      return true;
    }
    case 'setValue':
      if (!entry || record.readonly) return false;
      target.setValue(node, data.value ?? '');
      return true;
    case 'scrollIntoView': target.scrollIntoView(node); return true;
    case 'scrollUp': case 'scrollDown': case 'scrollLeft': case 'scrollRight': {
      if (role !== 'scrollview') return false;
      const size = target.viewport(node), sign = action === 'scrollUp' || action === 'scrollLeft' ? -1 : 1;
      if (action === 'scrollUp' || action === 'scrollDown') target.scrollBy(node, 0, sign * size.height * PAGE_SCROLL);
      else target.scrollBy(node, sign * size.width * PAGE_SCROLL, 0);
      return true;
    }
    case 'setScrollOffset': case 'scrollToPoint':
      if (role !== 'scrollview') return false;
      target.scrollTo(node, data.x ?? 0, data.y ?? 0);
      return true;
    case 'showContextMenu': target.dispatch(node, 'contextmenu', ''); return true;
    case 'setTextSelection':
      // A1b: the caret / selection a screen reader sets, through the editor's own selection path
      if (!entry || target.setSelection === undefined) return false;
      target.setSelection(node, data.anchor ?? 0, data.focus ?? data.anchor ?? 0);
      return true;
    case 'replaceSelectedText':
      // A range edit (AT-SPI InsertText / DeleteText set the selection first; macOS sets AXSelectedText)
      if (!entry || record.readonly || target.replaceSelection === undefined) return false;
      target.replaceSelection(node, data.value ?? '');
      return true;
  }
  return false;
}

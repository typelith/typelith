import type { Element, InputElement, ScrollElement } from '../../dom/dom-types.js';
import type { ElementKind, MountHost } from '../protocol/contract.js';

export interface Control<N> {
  node: N;
  element: Element;
  removed: boolean;
  identity: string;
  kind: ElementKind | undefined;
  controlled: boolean;
}

function unique<N>(nodes: readonly Control<N>[]): Map<string, Control<N> | null> {
  const result = new Map<string, Control<N> | null>();
  for (const record of nodes) {
    if (!record.identity || record.removed) continue;
    result.set(record.identity, result.has(record.identity) ? null : record);
  }
  return result;
}

// Restoring replaces the native editor. IME composition is interrupted. Never
// replay marked text as an edit or dispatch input/change during restoration.
export function captureControls<N>(host: MountHost<N>, nodes: readonly Control<N>[]): (fresh: readonly Control<N>[]) => void {
  const focused = host.focused();
  const restore = new Map<string, (target: Control<N>) => void>();
  for (const [key, old] of unique(nodes)) {
    if (!old) continue;
    const focus = old.node === focused;
    const scroll = old.kind === 'scroll' ? old.element as ScrollElement : undefined;
    const input = old.kind === 'input' || old.kind === 'textarea' ? old.element as InputElement : undefined;
    if (!focus && !scroll && !input) continue;
    const left = scroll?.scrollLeft ?? 0, top = scroll?.scrollTop ?? 0;
    const draft = input && !old.controlled ? host.draft(old.node, input) : undefined;
    const start = input?.selectionStart ?? 0, end = input?.selectionEnd ?? start;
    const direction = input?.selectionDirection ?? 'none';
    const field = input !== undefined;
    restore.set(key, target => {
      if (target.removed) return;
      if (field) {
        const editor = target.element as InputElement;
        if (!target.controlled && draft !== undefined) editor.value = draft;
        const len = editor.value.length;
        editor.setSelectionRange(Math.min(start, len), Math.min(end, len), direction);
      }
      if (focus && host.focused() === null) target.element.focus({preventScroll: true});
      if (left || top) target.element.scrollTo({
        left: Math.max(0, Math.min(left, host.scrollMax(target.node, 0))),
        top: Math.max(0, Math.min(top, host.scrollMax(target.node, 1))), behavior: 'instant',
      });
    });
  }
  return fresh => {
    if (!restore.size) return;
    const targets = unique(fresh);
    host.afterLayout(() => {
      for (const [key, apply] of restore) {
        const target = targets.get(key);
        if (target) apply(target);
      }
    });
  };
}

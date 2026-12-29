import { bindSwitchedBack } from '../runtime/runtime.js';
import { defer, effect, untracked } from '../signals/index.js';
import { currentOwner } from '../signals/core.js';
import { guard } from '../runtime/callbacks.js';
import type { Attachment } from '../runtime/attachments.js';
import type { Element } from '../dom/dom-types.js';

export interface BackOptions {
  /** The user went back: the button, the key, or the gesture let go past its threshold. The page decides what happens. */
  onBack(): void;
  /** The gesture, 0 to 1, with the screen edge it comes from. Without it iOS has no edge gesture for the page. */
  onProgress?(progress: number, edge: 'left' | 'right'): void;
  /** The gesture ended without going back: undo what onProgress did. */
  onCancel?(): void;
  /** Reactive. While false Back goes on to the page below, and past the last one to the system. */
  enabled?: () => boolean;
}

/**
 * `use={back({ onBack })}` on a page: the page takes the system's Back while it is mounted. The page mounted last comes first;
 * an open menu or dialog comes before every page.
 */
export function back(options: BackOptions): Attachment<Element> {
  return element => {
    const on = (): boolean => options.enabled?.() ?? true;
    const owner = currentOwner();
    // Registered once: turning a page off and on again leaves it where it was, under the pages mounted after it.
    const route = untracked(() => bindSwitchedBack(element, 'tab', event => guard(() => {
      switch (event.kind) {
        case 'BackBegin': options.onProgress?.(0, event.edge); return;
        case 'BackProgress': options.onProgress?.(event.progress, event.edge); return;
        case 'BackCancel': options.onCancel?.(); return;
        default: options.onBack();
      }
    }, owner), options.onProgress !== undefined, on()));
    defer(route.off);
    if (options.enabled !== undefined) effect(() => { const value = on(); untracked(() => route.enable(value)); });
  };
}

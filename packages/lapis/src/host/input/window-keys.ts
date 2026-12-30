// Window-level keyboard event channel for capability packages (@lapisui/shortcut scope: "app").
// Pure TS with no compositor or DOM dependency so importing `@lapisui/core/window-runtime` outside a render stays lightweight.
import { surfaceOwners } from '../window/window-lifecycle.js';
import { guard, type CallbackOwner } from '../../runtime/callbacks.js';
import { currentOwner } from '../../signals/core.js';

export interface WindowKeyEvent {
  readonly type: 'keydown' | 'keyup';
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  /** True when focus is inside an editable text field (<Input>, <TextArea>, contentEditable). */
  readonly inTextInput: boolean;
  readonly defaultPrevented: boolean;
  preventDefault(): void;
}

export type WindowKeyListener = (event: WindowKeyEvent) => void;

export class WindowKeys {
  private readonly listeners: WindowKeyListener[] = [];
  private readonly owners: CallbackOwner[] = [];
  private readonly watchers: (() => void)[] = [];

  get size(): number { return this.listeners.length; }

  subscribe(listener: WindowKeyListener): () => void {
    if (this.listeners.indexOf(listener) < 0) {
      const wasEmpty = this.listeners.length === 0;
      this.listeners.push(listener);
      this.owners.push(currentOwner());
      if (wasEmpty) this.notifyWatchers();
    }
    return () => {
      const at = this.listeners.indexOf(listener);
      if (at < 0) return;
      this.listeners.splice(at, 1);
      this.owners.splice(at, 1);
      if (this.listeners.length === 0) this.notifyWatchers();
    };
  }

  /** Internal host hook: notified when the subscriber set crosses empty <-> non-empty. */
  watch(callback: () => void): () => void {
    if (this.watchers.indexOf(callback) < 0) this.watchers.push(callback);
    return () => {
      const at = this.watchers.indexOf(callback);
      if (at >= 0) this.watchers.splice(at, 1);
    };
  }

  dispatch(event: WindowKeyEvent): void {
    if (this.listeners.length === 0) return;
    const owners = this.owners.slice();
    this.listeners.slice().forEach((listener, i) => guard(() => listener(event), owners[i]));
  }

  clear(): void {
    if (this.listeners.length === 0) return;
    this.listeners.length = 0;
    this.owners.length = 0;
    this.notifyWatchers();
  }

  private notifyWatchers(): void {
    if (this.watchers.length === 0) return;
    for (const callback of this.watchers.slice()) callback();
  }
}

export const primaryWindowKeys = new WindowKeys();

export function currentWindowKeys(): WindowKeys {
  const owner = surfaceOwners.context?.getStore() as { readonly keys?: WindowKeys } | undefined;
  return owner?.keys ?? primaryWindowKeys;
}

export function subscribeWindowKeys(listener: WindowKeyListener): () => void {
  return currentWindowKeys().subscribe(listener);
}

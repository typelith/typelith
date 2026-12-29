import type { Renderer } from '../../runtime/runtime.js';
import { findRoot } from '../../window/window.js';
import type { HapticKind, NativeMenuItem } from '../native/native-menu.js';

function host() { return (findRoot()?.renderer as Renderer<unknown> | undefined)?.host; }

export function supportsHaptic(): boolean { return host()?.supportsHaptic ?? false; }
export function supportsMenuBar(): boolean { return host()?.supportsMenuBar ?? false; }

export function haptic(kind: HapticKind): void {
  const root = findRoot();
  if (root && !root.window.data.peek().reducedMotion) (root.renderer as Renderer<unknown>).host.haptic?.(kind);
}

/** Replace this window's bar. A stale disposer cannot remove a newer bar. */
export function setMenuBar(items: readonly NativeMenuItem[], onSelect: (id: string) => void): () => void {
  return host()?.setMenuBar?.(items, onSelect) ?? (() => {});
}

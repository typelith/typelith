/** Renderer-independent operations for headless controls. No native handles cross this boundary. */
import type { Element } from '../dom/dom-types.js';
import type { AnchorPlacement, Box, ElementKind } from '../host/protocol/contract.js';
import type { NativeMenuItem, MenuAnchor } from '../host/native/native-menu.js';
import { ComponentView, ElementView, isElementMounted, getElementBinding, type ElementProps, type Renderer } from '../runtime/runtime.js';
import { currentRoot } from '../window/window.js';
import { bindStyle, type MotionValue } from '../motion/values.js';
import type { Child } from '../types.js';

export function lazyChild(build: () => Child): Child { return new ComponentView<undefined>(() => build(), undefined); }
export function elementPart(kind: ElementKind, props: ElementProps): Child { return new ElementView(kind, props); }
export function elementChildren(element: Element): Element[] {
  const { host, node } = getElementBinding(element);
  return host.children(node).map(child => host.element(child)).filter(isElementMounted);
}
export function setAttribute(element: Element, name: string, value: string | null): void {
  const { host, node } = getElementBinding(element);
  host.setAttribute(node, name, value);
}
/** The built-in element an event came from; undefined for a node Lapis did not mount. */
export function elementKind(element: Element): ElementKind | undefined {
  return isElementMounted(element) ? getElementBinding(element).kind : undefined;
}
export function hitThrough(element: Element): void {
  const { host, node } = getElementBinding(element);
  host.setHitThrough(node, true);
}
/** A target that is no element: a text selection, a pointer position. `getBoundingClientRect` (window coordinates) is read again
 *  after each layout (Web: on scroll and resize); `contextElement` is the element it moves with (default: the window). */
export interface VirtualElement { getBoundingClientRect(): Box; readonly contextElement?: Element | undefined }
export function anchorElement(element: Element, target: Element | VirtualElement, placement: AnchorPlacement, onSide: (side: AnchorPlacement['side']) => void): () => void {
  const { host, node } = getElementBinding(element);
  const within = (to: Element): typeof node => {
    const binding = getElementBinding(to);
    if (host !== binding.host) throw new Error('Cannot anchor across windows');
    return binding.node;
  };
  if (isElementMounted(target as Element)) return host.anchor(node, within(target as Element), placement, onSide);
  const virtual = target as VirtualElement, context = virtual.contextElement;
  return host.anchor(node, context === undefined ? null : within(context), placement, onSide, () => virtual.getBoundingClientRect());
}
export function anchorArrow(element: Element, overlay: Element): () => void {
  return getElementBinding(element).host.anchorArrow(getElementBinding(element).node, getElementBinding(overlay).node);
}
/** The range of this container, even when other containers follow the same value. */
export function scrollLimit(element: Element, axis: number): number {
  const { host, node } = getElementBinding(element);
  return host.scrollMax(node, axis);
}
export function translateX(element: Element, value: MotionValue): () => void {
  const { host, node } = getElementBinding(element);
  return bindStyle('translateX', value, x => host.setStyleValue(node, 'translateX', x), (prop, id) => host.bindValue(node, prop, id));
}
export function tabOrder(element: Element): Element[] {
  const { host, node } = getElementBinding(element);
  return host.tabOrder(node).map(child => host.element(child));
}
export function interaction() {
  const { host } = currentRoot().renderer as Renderer<unknown>;
  return {
    focused(): Element | null { const node = host.focused(); return node === null ? null : host.element(node); },
    now: () => host.now(),
    timer: (fn: () => void, delay: number) => host.timer(fn, delay),
    cancelTimer: (id: number) => host.cancelTimer(id),
    /** Absent without native menus. Returns undefined immediately if the host refuses, so the caller can draw the menu.
     *  Otherwise resolves to the chosen item's id, or null for dismissal or invalid input. */
    popupMenu: host.popupMenu === undefined ? undefined
      : (items: readonly NativeMenuItem[], at: MenuAnchor): Promise<string | null> | undefined => host.popupMenu!(items, at),
  };
}

/** A service is scoped to the current render root, including calls from UI events. */
const sessions = new WeakMap<object, Map<string, unknown>>();
export function sessionService<T>(key: string, create: () => T): T {
  const root = currentRoot();
  let services = sessions.get(root);
  if (!services) { services = new Map(); sessions.set(root, services); }
  if (!services.has(key)) services.set(key, create());
  return services.get(key) as T;
}
export function consumePointer(id: number): void {
  const { host } = currentRoot().renderer as Renderer<unknown>;
  host.consumePointer(id);
}

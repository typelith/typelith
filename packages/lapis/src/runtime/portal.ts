import { exit } from './attachments.js';
/** Portal: the only overlay primitive in the core. Layers stack by nesting on the scope tree. */
import { bindTheme } from '../styling/theme.js';
import { scope, Scope, defer } from '../signals/index.js';
import { RenderView, Place, Renderer, mount } from './runtime.js';
import { currentRoot, inRoot } from '../window/window.js';
import type { WindowState } from '../window/window.js';
import type { Element } from '../dom/dom-types.js';
import type { Child } from '../types.js';
import type { MountHost } from '../host/protocol/contract.js';

export interface PortalOptions {
  /** Omitted: automatic layer (nested under the nearest enclosing Portal). `window.topLayer`: above the whole hierarchy. Other elements: plain insertion. */
  target?: Element | undefined;
  /** Layers below this one (and the app content) cannot be hit, focused or read by screen readers; its child layers stay interactive. */
  modal?: boolean | undefined;
}
export interface PortalProps extends PortalOptions { children: Child }
export interface PortalHandle { dispose(): void; [Symbol.dispose](): void; [Symbol.asyncDispose](): Promise<void> }

class Layer {
  readonly children: Layer[] = [];
  inert = false;
  ending = false;
  constructor(readonly container: unknown, readonly parent: Layer | undefined, readonly top: boolean, readonly modal: boolean) {}
}
/** One per window: the hierarchy layer stack and the topLayer stack, each depth first. It holds no host: each app of the
 *  window passes its own, so its events are delegated at the layer roots whoever opened the first Portal. */
class LayerStack {
  private readonly hierarchy: Layer[] = [];
  private readonly upper: Layer[] = [];
  private contentInert = false;
  private static flatten(list: readonly Layer[], out: Layer[]): Layer[] { for (const layer of list) { out.push(layer); LayerStack.flatten(layer.children, out); } return out; }
  order(): Layer[] { return LayerStack.flatten(this.upper, LayerStack.flatten(this.hierarchy, [])); }
  add(host: MountHost<unknown>, layer: Layer): void {
    (layer.parent ? layer.parent.children : layer.top ? this.upper : this.hierarchy).push(layer);
    const roots = host.layers(), same = LayerStack.flatten(layer.top ? this.upper : this.hierarchy, []);
    const next = same[same.indexOf(layer) + 1];
    host.insert(layer.top ? roots.top : roots.hierarchy, layer.container, next ? next.container : null);
    this.refresh(host);
  }
  remove(host: MountHost<unknown>, layer: Layer): void {
    const siblings = layer.parent ? layer.parent.children : layer.top ? this.upper : this.hierarchy;
    const index = siblings.indexOf(layer); if (index < 0) return;
    siblings.splice(index, 1);
    // Children close with their parent scope; drop any still listed so the order stays consistent.
    for (const child of layer.children.slice()) this.remove(host, child);
    if (layer.inert) { layer.inert = false; host.setInert(layer.container, false); }
    this.refresh(host);
  }
  refresh(host: MountHost<unknown>): void {
    const order = this.order();
    let modal = -1;
    for (let i = 0; i < order.length; i++) if (order[i]!.modal && !order[i]!.ending) modal = i;
    for (let i = 0; i < order.length; i++) {
      const layer = order[i]!, inert = layer.ending || i < modal;
      if (layer.inert !== inert) { layer.inert = inert; host.setInert(layer.container, inert); }
    }
    if (this.contentInert !== modal >= 0) { this.contentInert = modal >= 0; host.setContentInert(this.contentInert); }
  }
}
const stacks = new WeakMap<WindowState, LayerStack>();
function stackOf(window: WindowState): LayerStack {
  let stack = stacks.get(window);
  if (!stack) { stack = new LayerStack(); stacks.set(window, stack); }
  return stack;
}
/** Layer of each layered Portal's content scope: the parent of auto Portals opened inside it. */
const layerScopes = new WeakMap<Scope, Layer>();
function enclosingLayer(): Layer | undefined {
  for (let owner = Scope.current(); owner; owner = owner.parent) { const found = layerScopes.get(owner); if (found) return found; }
  return undefined;
}
function open<N>(renderer: Renderer<N>, options: PortalOptions, content: () => Child): void {
  const host = renderer.host, window = currentRoot().window, target = options.target;
  const targetNode = target === undefined ? undefined : host.target(target);
  const top = targetNode !== undefined && host.hasLayers() && targetNode === host.layers().top;
  if (targetNode !== undefined && !top) {
    if (options.modal) throw new Error('Portal modal requires the automatic layer or window.topLayer');
    const staged = renderer.isStaged(), container = staged ? host.createElement('view') : targetNode;
    if (staged) {
      const owner = renderer.own(container, true).owner;
      renderer.afterInsert(() => {
        if (owner.disposed) return;
        for (const node of host.children(container)) host.insert(targetNode, node, null);
        renderer.relocate(container, targetNode);
      });
    }
    fill(renderer, container, content);
    return;
  }
  const parent = top ? undefined : enclosingLayer();
  const container = host.createLayer(options.modal === true), layer = new Layer(container as unknown, parent, parent ? parent.top : top, options.modal === true);
  const owner = Scope.current()!, stack = stackOf(window), shared = host as MountHost<unknown>;
  layerScopes.set(owner, layer);
  renderer.own(container);
  // Logical closure releases the page before an animated layer leaves the tree.
  const ending = (value: boolean): void => {
    if (!added || owner.disposed) return;
    layer.ending = value;
    stack.refresh(shared);
  };
  exit(() => ending(true), { onCancel: () => ending(false) })(host.element(container));
  let added = false;
  defer(() => { layerScopes.delete(owner); if (added) stack.remove(shared, layer); });
  const attach = (): void => { if (renderer.alive && !owner.disposed) { added = true; stack.add(shared, layer); } };
  if (renderer.isStaged()) renderer.afterInsert(attach); else attach();
  fill(renderer, container, content);
}
function fill<N>(renderer: Renderer<N>, container: N, content: () => Child): void {
  // A portal follows its source theme even though its physical ancestors differ.
  const host = renderer.host, wrapper = host.themeContainer?.(container, null);
  if (wrapper !== undefined) { renderer.own(wrapper); bindTheme(host, wrapper); }
  mount(content(), new Place(renderer, wrapper ?? container, null));
}
class PortalView extends RenderView {
  constructor(readonly props: PortalProps) { super(); }
  override mount<N>(place: Place<N>): void {
    const owner = scope();
    owner.run(() => open(place.renderer, { target: this.props.target, modal: this.props.modal }, () => this.props.children));
  }
}
/** `<Portal target? modal?>`: `target` is read once at mount. */
export function Portal(props: PortalProps): Child { return new PortalView(props); }
class Handle implements PortalHandle {
  constructor(readonly owner: Scope, readonly renderer: Renderer<unknown>) {}
  dispose(): void { this.owner.dispose(); }
  [Symbol.dispose](): void { this.dispose(); }
  /** Plays the exit (async cleanups of the subtree) before removing the nodes. */
  [Symbol.asyncDispose](): Promise<void> { return this.owner.disposed ? Promise.resolve() : this.renderer.retire(this.owner, 'sync'); }
}
/** Imperative Portal. Owned by the current scope (closes with it); called from an event handler, by the window (it outlives the component,
 *  and closes with the window). */
export function portal(fn: () => Child, options: PortalOptions = {}): PortalHandle {
  const root = currentRoot(), renderer = root.renderer as Renderer<unknown>, owner = inRoot(root, scope);
  try { renderer.transaction(() => owner.run(() => open(renderer, options, fn))); }
  catch (error) { owner.dispose(); throw error; }
  return new Handle(owner, renderer);
}

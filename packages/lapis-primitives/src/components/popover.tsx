/** Popover: non-modal content anchored to its trigger, in an automatic Portal layer. */
import { createContext, Show, Portal, type Child, type ViewProps as BaseViewProps, type Element, type Event } from '@lapisui/core';
import { type ButtonProps as BaseButtonProps } from './button.js';
import { anchorArrow } from '@lapisui/core/bridge';
import { defer, effect, signal, untracked } from '@lapisui/core/signals';
import { Controllable, renderPart, later, openState, uid } from './shared.js';
import { anchored, fitted } from './anchored.js';
import { dismiss, focusTrap, returnFocus } from './behaviors.js';
import type { AnchorOptions, AnchorSide } from './behaviors.js';
import { closer, labelled, track } from './dialog.js';

export interface PopoverProps { open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; children?: Child }
export interface PopoverContentProps extends ViewProps, AnchorOptions {
  /** Element focused on open (default: the first in Tab order, else the content). */
  initialFocus?: () => Element | null | undefined;
  onEscapeKeyDown?: (event: Event) => void;
  onPointerDownOutside?: (event: Event) => void;
}
class PopoverState {
  readonly open: Controllable<boolean>;
  readonly contentId = uid('popover');
  readonly triggerId = uid('popover-trigger');
  /** The trigger's id while it is mounted: the content is labelled by it. */
  readonly label = signal<string | undefined>(undefined);
  /** The side the content is on, for the arrow's `data-side`. */
  side: () => AnchorSide = () => 'bottom';
  readonly controls = signal<string | undefined>(undefined);
  readonly trigger = signal<Element | undefined>(undefined);
  readonly anchor = signal<Element | undefined>(undefined);
  readonly content = signal<Element | undefined>(undefined);
  /** `fit`: the arrow leaves the children, which are scrolled and clipped, for the content itself. */
  fit = false;
  readonly arrow = signal<Child | undefined>(undefined);
  constructor(props: PopoverProps) { this.open = new Controllable(() => props.open, props.defaultOpen ?? false, () => props.onOpenChange); }
}
const PopoverContext = createContext<PopoverState | undefined>(undefined);
function state(part: string): PopoverState {
  const value = PopoverContext.value;
  if (value === undefined) throw new Error(part + ' must be inside <Popover>');
  return value;
}
export function Popover(p: PopoverProps): Child {
  return later(() => PopoverContext.Provider({ value: new PopoverState(p), get children() { return p.children; } }));
}
function Trigger(p: ButtonProps): Child {
  return later(() => {
    const s = state('Popover.Trigger');
    const use = [track(s.trigger), labelled(s.label, p.id ?? s.triggerId)], toggle = (): void => s.open.set(!s.open.peek());
    const controls = (): string | undefined => s.open.value ? s.controls.value : undefined, dataState = (): string => openState(s.open.value);
    const a11yState = { hasPopup: 'dialog' as const, get expanded() { return s.open.value; }, get controls() { return controls(); } };
    return renderPart('button', p, {
      id: () => p.id ?? s.triggerId, state: a11yState, attrs: [['data-state', dataState]],
      use, on: { onClick: toggle },
    });
  });
}
/** Optional element to anchor to instead of the trigger. */
function Anchor(p: ViewProps): Child {
  return later(() => {
    const s = state('Popover.Anchor'), use = [track(s.anchor)];
    return renderPart('view', p, { use });
  });
}
function Content(p: PopoverContentProps): Child {
  return later(() => {
    const s = state('Popover.Content');
    return Show({ get when() { return s.open.value; }, children: () => later(() => {
      const place = anchored(() => s.anchor.value ?? s.trigger.value, p);
      s.fit = !!p.fit;
      s.side = place.side;
      returnFocus(() => s.content.peek());
      const dataState = (): string => openState(s.open.value);
      const base = { role: 'dialog' as const, tabIndex: -1, get labelledBy() { return s.label.value; } };
      const use = [track(s.content), labelled(s.controls, p.id ?? s.contentId), place.use, dismiss(closer(() => s.open.set(false), p), { inside: () => [s.trigger.peek(), s.anchor.peek()] }), focusTrap({ initialFocus: p.initialFocus, restoreFocus: false, loop: false })];
      return Portal({ children: renderPart('view', p, {
        base, id: () => p.id ?? s.contentId,
        attrs: [['data-state', dataState], ...place.attrs],
        use, ...fitted(p, Show({ get when() { return s.arrow.value !== undefined; }, children: () => s.arrow.peek() })),
      }) });
    }) });
  });
}
function Close(p: ButtonProps): Child {
  return later(() => {
    const s = state('Popover.Close'), close = (): void => s.open.set(false);
    return renderPart('button', p, { on: { onClick: close } });
  });
}
Popover.Trigger = Trigger;
Popover.Anchor = Anchor;
Popover.Content = Content;
Popover.Close = Close;
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
/** Sits on the edge of the content that faces the trigger, at the trigger's centre, clear of the rounded corners. */
Popover.Arrow = (p: ViewProps): Child => later(() => {
  const s = state('Popover.Arrow'), a11yState = { hidden: true };
  const use = [(element: Element): void => {
    effect(() => { const content = s.content.value; if (content) defer(untracked(() => anchorArrow(element, content))); });
  }];
  const arrow = renderPart('view', p, { state: a11yState, use, attrs: [['data-arrow', () => ''], ['data-side', () => s.side()]] });
  if (!s.fit) return arrow;
  s.arrow.value = arrow;
  defer(() => { s.arrow.value = undefined; });
  return null;
});

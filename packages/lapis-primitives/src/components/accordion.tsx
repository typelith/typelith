/**
 * Accordion: stacked Collapsible sections. type "single" keeps at most one open (`collapsible` lets it close
 * again), "multiple" any number. Each trigger is a button with aria-expanded / aria-controls; each panel is role="region" labelled by
 * its trigger. Up / Down / Home / End move between triggers (Left / Right when horizontal).
 */
import { createContext, Show, type Child, type Element, type ViewProps as BaseViewProps } from '@lapisui/core';
import { type ButtonProps as BaseButtonProps } from './button.js';
import { defer, signal, type Signal } from '@lapisui/core/signals';
import { Controllable, renderPart, flag, hiddenWhen, later, openState, uid } from './shared.js';
import { rovingFocus } from './behaviors.js';
import type { RovingFocus } from './behaviors.js';
import { labelled } from './dialog.js';

interface AccordionCommon extends ViewProps { disabled?: boolean; orientation?: 'vertical' | 'horizontal' }
export interface AccordionSingleProps extends AccordionCommon {
  type: 'single'; value?: string | null; defaultValue?: string | null; onValueChange?: (value: string | null) => void;
  /** The open item closes again on its trigger (default false). */
  collapsible?: boolean;
}
export interface AccordionMultipleProps extends AccordionCommon {
  type: 'multiple'; value?: readonly string[]; defaultValue?: readonly string[]; onValueChange?: (value: readonly string[]) => void;
}
export type AccordionProps = AccordionSingleProps | AccordionMultipleProps;
export interface AccordionItemProps extends ViewProps { value: string; disabled?: boolean }
export interface AccordionContentProps extends ViewProps { keepMounted?: boolean }

class AccordionState {
  readonly open: Controllable<readonly string[]>;
  readonly roving: RovingFocus;
  readonly disabled = new Map<Element, () => boolean>();
  readonly base = uid('accordion');
  private readonly ids = new Map<string, Signal<string | undefined>>();
  constructor(readonly props: AccordionProps) {
    if (props.type === 'single') {
      const single = props;
      this.open = new Controllable<readonly string[]>(
        () => single.value === undefined ? undefined : single.value === null ? [] : [single.value],
        single.defaultValue === undefined || single.defaultValue === null ? [] : [single.defaultValue],
        () => single.onValueChange === undefined ? undefined : (next: readonly string[]) => single.onValueChange!(next[0] ?? null));
    } else {
      const multiple = props;
      this.open = new Controllable<readonly string[]>(() => multiple.value, multiple.defaultValue ?? [], () => multiple.onValueChange);
    }
    this.roving = rovingFocus({ orientation: props.orientation === 'horizontal' ? 'horizontal' : 'vertical', loop: true, skip: item => this.disabled.get(item)?.() ?? false });
  }
  isOpen(value: string): boolean { return this.open.value.includes(value); }
  toggle(value: string): void {
    const now = this.open.peek(), open = now.includes(value);
    if (this.props.type === 'single') {
      if (open && !this.props.collapsible) return;
      this.open.set(open ? [] : [value]);
    } else this.open.set(open ? now.filter(v => v !== value) : [...now, value]);
  }
  slot(kind: string, value: string): Signal<string | undefined> {
    let slot = this.ids.get(kind + ' ' + value);
    if (slot === undefined) this.ids.set(kind + ' ' + value, slot = signal<string | undefined>(undefined));
    return slot;
  }
  // aria-controls / aria-labelledby are lists split at spaces: an id has none
  generated(kind: string, value: string): string { return this.base + '-' + kind + '-' + encodeURIComponent(value); }
}
class ItemState { constructor(readonly value: string, readonly disabled: () => boolean) {} }
const AccordionContext = createContext<AccordionState | undefined>(undefined);
const ItemContext = createContext<ItemState | undefined>(undefined);
function need<T>(value: T | undefined, what: string, parent: string): T {
  if (value === undefined) throw new Error(what + ' must be inside ' + parent);
  return value;
}
export function Accordion(p: AccordionProps): Child {
  return later(() => {
    const s = new AccordionState(p);
    const orientation = (): string => p.orientation ?? 'vertical';
    return AccordionContext.Provider({ value: s, children: renderPart('view', p, {
      attrs: [['data-orientation', orientation], ['data-disabled', () => flag(p.disabled)]], use: [s.roving],
    }) });
  });
}
function Item(p: AccordionItemProps): Child {
  return later(() => {
    const s = need(AccordionContext.value, 'Accordion.Item', '<Accordion>');
    const item = new ItemState(p.value, () => !!(p.disabled || s.props.disabled));
    const dataState = (): string => openState(s.isOpen(p.value)), orientation = (): string => s.props.orientation ?? 'vertical';
    return ItemContext.Provider({ value: item, children: renderPart('view', p, {
      attrs: [['data-state', dataState], ['data-disabled', () => flag(item.disabled())], ['data-orientation', orientation]],
    }) });
  });
}
function Trigger(p: ButtonProps): Child {
  return later(() => {
    const s = need(AccordionContext.value, 'Accordion.Trigger', '<Accordion>'), item = need(ItemContext.value, 'Accordion.Trigger', 'Accordion.Item');
    const open = (): boolean => s.isOpen(item.value);
    // A single open item that cannot collapse is aria-disabled (it cannot be closed from its trigger).
    const locked = (): boolean => s.props.type === 'single' && !s.props.collapsible && open();
    const controls = (): string => s.slot('panel', item.value).value ?? s.generated('panel', item.value), lockedAria = (): true | undefined => locked() ? true : undefined;
    const use = [(element: Element): void => { s.disabled.set(element, item.disabled); defer(() => { s.disabled.delete(element); }); }, s.roving.item, labelled(s.slot('trigger', item.value), p.id ?? s.generated('trigger', item.value))];
    const toggle = (): void => { if (!item.disabled()) s.toggle(item.value); };
    const state = { get expanded() { return open(); }, get controls() { return controls(); }, get disabled() { return lockedAria() ? 'focusable' as const : undefined; } };
    return renderPart('button', p, {
      id: () => p.id ?? s.generated('trigger', item.value), disabled: () => item.disabled(), state,
      attrs: [['data-state', () => openState(open())], ['data-disabled', () => flag(item.disabled())]],
      use, on: { onClick: toggle },
    });
  });
}
function Content(p: AccordionContentProps): Child {
  return later(() => {
    const s = need(AccordionContext.value, 'Accordion.Content', '<Accordion>'), item = need(ItemContext.value, 'Accordion.Content', 'Accordion.Item');
    const open = (): boolean => s.isOpen(item.value);
    const panel = (): Child => {
      const use = [labelled(s.slot('panel', item.value), p.id ?? s.generated('panel', item.value)), hiddenWhen(() => !open())];
      const labelledBy = (): string => s.slot('trigger', item.value).value ?? s.generated('trigger', item.value);
      const state = { get labelledBy() { return labelledBy(); } };
      return renderPart('view', p, {
        base: { role: 'region' }, state, id: () => p.id ?? s.generated('panel', item.value), use,
        attrs: [['data-state', () => openState(open())], ['data-disabled', () => flag(item.disabled())]],
        style: () => open() ? undefined : { display: 'none' },
      });
    };
    return p.keepMounted ? panel() : Show({ get when() { return open(); }, children: panel });
  });
}
Accordion.Item = Item;
Accordion.Trigger = Trigger;
Accordion.Content = Content;
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;

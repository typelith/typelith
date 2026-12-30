/** Tabs, Collapsible and Separator. */
import { createContext, Show, type Child, type ViewProps as BaseViewProps, type Element, type Event, type KeyboardEvent } from '@lapisui/core';
import { type ButtonProps as BaseButtonProps } from './button.js';
import { computed, defer, signal, type Signal } from '@lapisui/core/signals';
import { Controllable, renderPart, flag, hiddenWhen, later, openState, uid } from './shared.js';
import { labelled } from './dialog.js';
import { rovingFocus } from './behaviors.js';
import type { RovingFocus } from './behaviors.js';

export interface TabsProps extends ViewProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  orientation?: 'horizontal' | 'vertical';
  /** automatic (default): arrow keys select the focused tab; manual: Enter / Space select it. */
  activationMode?: 'automatic' | 'manual';
}
export interface TabsListProps extends ViewProps { loop?: boolean }
export interface TabsTriggerProps extends Omit<ButtonProps, 'autofocus'> { value: string; disabled?: boolean }
export interface TabsContentProps extends ViewProps {
  value: string;
  /** Keep the panel mounted while inactive (hidden with display: none), so its state survives. */
  keepMounted?: boolean;
}
class TabsState {
  readonly value: Controllable<string | undefined>;
  readonly base = uid('tabs');
  roving: RovingFocus | undefined;
  readonly triggers = new Map<Element, () => string>();
  /** Where Tab enters the list: the selected tab, or the first one that can be used. */
  readonly entry = computed(() => this.roving?.entry(item => this.triggers.get(item)?.() === this.value.value));
  constructor(readonly props: TabsProps) {
    this.value = new Controllable<string | undefined>(() => props.value, props.defaultValue, () => props.onValueChange as ((value: string | undefined) => void) | undefined);
  }
  private readonly ids = new Map<string, Signal<string | undefined>>();
  /** The id a mounted trigger / panel of `value` registered (a user id wins over the generated one). */
  slot(kind: 'trigger' | 'panel', value: string): Signal<string | undefined> {
    let slot = this.ids.get(kind + ' ' + value);
    if (slot === undefined) this.ids.set(kind + ' ' + value, slot = signal<string | undefined>(undefined));
    return slot;
  }
  triggerId(value: string): string { return this.slot('trigger', value).value ?? this.generated('trigger', value); }
  panelId(value: string): string { return this.slot('panel', value).value ?? this.generated('panel', value); }
  // aria-controls / aria-labelledby are lists split at spaces: an id has none
  generated(kind: 'trigger' | 'panel', value: string): string { return this.base + '-' + kind + '-' + encodeURIComponent(value); }
  get orientation(): 'horizontal' | 'vertical' { return this.props.orientation ?? 'horizontal'; }
}
const TabsContext = createContext<TabsState | undefined>(undefined);
function state(part: string): TabsState {
  const value = TabsContext.value;
  if (value === undefined) throw new Error(part + ' must be inside <Tabs>');
  return value;
}
export function useTabsValue(): () => string | undefined {
  const s = TabsContext.value;
  return () => s?.value.value;
}
export function Tabs(p: TabsProps): Child {
  return later(() => {
    const s = new TabsState(p);
    const orientation = (): string => s.orientation;
    return TabsContext.Provider({ value: s, children: renderPart('view', p, { attrs: [['data-orientation', orientation]] }) });
  });
}
/** role="tablist": arrow keys along the orientation move between tabs. */
function List(p: TabsListProps): Child {
  return later(() => {
    const s = state('Tabs.List'), disabled = new Map<Element, () => boolean>();
    s.roving = rovingFocus({
      orientation: () => s.orientation, loop: p.loop, skip: item => disabled.get(item)?.() ?? false,
      onMove: item => { if (s.props.activationMode !== 'manual') { const value = s.triggers.get(item)?.(); if (value !== undefined) s.value.set(value); } },
    });
    const roving = s.roving;
    listDisabled.set(s, disabled);
    const orientation = (): string => s.orientation;
    const base = { role: 'tablist' as const }, a11yState = { get orientation() { return orientation() as 'horizontal' | 'vertical'; } };
    return renderPart('view', p, { base, state: a11yState, attrs: [['data-orientation', orientation]], use: [roving] });
  });
}
const listDisabled = new WeakMap<TabsState, Map<Element, () => boolean>>();
/** role="tab": selected by click (and Enter / Space in manual mode); only one tab is in the Tab order, the selected one if it can be used. */
function Trigger(p: TabsTriggerProps): Child {
  return later(() => {
    const s = state('Tabs.Trigger'), selected = (): boolean => s.value.value === p.value, select = (): void => { if (!p.disabled) s.value.set(p.value); };
    const roving = s.roving, self = signal<Element | undefined>(undefined);
    const use = [labelled(s.slot('trigger', p.value), p.id ?? s.generated('trigger', p.value)), (element: Element): void => {
      self.value = element; s.triggers.set(element, () => p.value); listDisabled.get(s)?.set(element, () => !!p.disabled);
      defer(() => { s.triggers.delete(element); listDisabled.get(s)?.delete(element); });
    }, ...(roving ? [roving.item] : [])];
    const key = (event: Event): void => { const key = (event as KeyboardEvent).key; if (key === 'Enter' || key === ' ') { event.preventDefault(); select(); } };
    const controls = (): string => s.panelId(p.value), dataState = (): string => selected() ? 'active' : 'inactive', orientation = (): string => s.orientation;
    const base = { role: 'tab' as const, get tabIndex() { return self.value !== undefined && s.entry.value === self.value ? 0 : -1; } }, a11yState = { get selected() { return selected(); }, get controls() { return controls(); } };
    return renderPart('button', p, {
      base, state: a11yState, id: () => p.id ?? s.generated('trigger', p.value), disabled: () => p.disabled,
      attrs: [['data-state', dataState], ['data-disabled', () => flag(p.disabled)], ['data-orientation', orientation]],
      use, on: { onClick: select, onKeyDown: key },
    });
  });
}
/** role="tabpanel": mounted while its tab is selected, or always with keepMounted (hidden while inactive). */
function Content(p: TabsContentProps): Child {
  return later(() => {
    const s = state('Tabs.Content'), selected = (): boolean => s.value.value === p.value;
    const panel = (): Child => {
      const id = (): string => p.id ?? s.generated('panel', p.value), labelledBy = (): string => s.triggerId(p.value);
      const dataState = (): string => selected() ? 'active' : 'inactive', orientation = (): string => s.orientation;
      const use = [labelled(s.slot('panel', p.value), id()), hiddenWhen(() => !selected())];
      const base = { role: 'tabpanel' as const, tabIndex: 0 }, a11yState = { get labelledBy() { return labelledBy(); } };
      return renderPart('view', p, { base, state: a11yState, id, use,
        attrs: [['data-state', dataState], ['data-orientation', orientation]], style: () => selected() ? undefined : { display: 'none' } });
    };
    return p.keepMounted ? panel() : Show({ get when() { return selected(); }, children: panel });
  });
}
Tabs.List = List;
Tabs.Trigger = Trigger;
Tabs.Content = Content;

export interface CollapsibleProps extends ViewProps { open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; disabled?: boolean }
export interface CollapsibleContentProps extends ViewProps { keepMounted?: boolean }
class CollapsibleState {
  readonly open: Controllable<boolean>;
  readonly contentId = uid('collapsible');
  readonly controls = signal<string | undefined>(undefined);
  constructor(readonly props: CollapsibleProps) { this.open = new Controllable(() => props.open, props.defaultOpen ?? false, () => props.onOpenChange); }
}
const CollapsibleContext = createContext<CollapsibleState | undefined>(undefined);
function collapsible(part: string): CollapsibleState {
  const value = CollapsibleContext.value;
  if (value === undefined) throw new Error(part + ' must be inside <Collapsible>');
  return value;
}
export function Collapsible(p: CollapsibleProps): Child {
  return later(() => {
    const s = new CollapsibleState(p);
    const dataState = (): string => openState(s.open.value), disabled = (): string | undefined => flag(p.disabled);
    return CollapsibleContext.Provider({ value: s, children: renderPart('view', p, { attrs: [['data-state', dataState], ['data-disabled', disabled]] }) });
  });
}
function CollapsibleTrigger(p: ButtonProps): Child {
  return later(() => {
    const s = collapsible('Collapsible.Trigger');
    const controls = (): string | undefined => s.open.value ? s.controls.value : undefined, dataState = (): string => openState(s.open.value);
    const toggle = (): void => { if (!s.props.disabled) s.open.set(!s.open.peek()); };
    const a11yState = { get expanded() { return s.open.value; }, get controls() { return controls(); } };
    return renderPart('button', p, {
      disabled: () => s.props.disabled, state: a11yState,
      attrs: [['data-state', dataState], ['data-disabled', () => flag(s.props.disabled)]],
      on: { onClick: toggle },
    });
  });
}
function CollapsibleContent(p: CollapsibleContentProps): Child {
  return later(() => {
    const s = collapsible('Collapsible.Content');
    const panel = (): Child => {
      const use = [labelled(s.controls, p.id ?? s.contentId), hiddenWhen(() => !s.open.value)];
      const dataState = (): string => openState(s.open.value), disabled = (): string | undefined => flag(s.props.disabled);
      return renderPart('view', p, { id: () => p.id ?? s.contentId, use,
        attrs: [['data-state', dataState], ['data-disabled', disabled]], style: () => s.open.value ? undefined : { display: 'none' } });
    };
    return p.keepMounted ? panel() : Show({ get when() { return s.open.value; }, children: panel });
  });
}
Collapsible.Trigger = CollapsibleTrigger;
Collapsible.Content = CollapsibleContent;

export interface SeparatorProps extends ViewProps {
  orientation?: 'horizontal' | 'vertical';
  /** Purely visual: role="none" instead of role="separator". */
  decorative?: boolean;
}
/** role="separator" (aria-orientation when vertical), data-orientation. */
export function Separator(p: SeparatorProps): Child {
  const orientation = (): 'horizontal' | 'vertical' => p.orientation ?? 'horizontal';
  const aria = (): 'vertical' | undefined => !p.decorative && orientation() === 'vertical' ? 'vertical' : undefined;
  const base = { role: p.decorative ? 'none' as const : 'separator' as const }, a11yState = { get orientation() { return aria(); } };
  return renderPart('view', p, { base, state: a11yState, attrs: [['data-orientation', orientation]] });
}
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;

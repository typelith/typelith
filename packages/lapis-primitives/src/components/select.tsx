/**
 * Select: a button (role="combobox") that opens an anchored listbox of options. Arrow keys / Home / End move
 * between options (rovingFocus), typing jumps (typeahead), Enter / Space / click choose one and close, Escape or an outside press
 * close, focus returns to the trigger. ArrowDown / ArrowUp / Enter / Space on the trigger open it with the chosen option focused.
 */
import { createContext, Show, Portal, View, type Child, type TextProps as BaseTextProps, type ViewProps as BaseViewProps, type Element, type Event, type KeyboardEvent } from '@lapisui/core';
import { expression } from '@lapisui/core/bridge';
import { type ButtonProps as BaseButtonProps } from './button.js';
import { defer, effect, signal } from '@lapisui/core/signals';
import { PopupList, PopupState, textOf } from './popup.js';
import { Controllable, renderPart, flag, later, openState } from './shared.js';
import { anchored, asWide, fitted } from './anchored.js';
import { dismiss, returnFocus } from './behaviors.js';
import type { AnchorOptions } from './behaviors.js';
import { closer, labelled, track } from './dialog.js';

export interface SelectProps {
  value?: string; defaultValue?: string; onValueChange?: (value: string) => void;
  open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void;
  disabled?: boolean; required?: boolean;
  children?: Child;
}
export interface SelectValueProps extends TextProps { placeholder?: string }
export interface SelectContentProps extends ViewProps, AnchorOptions {
  onEscapeKeyDown?: (event: Event) => void;
  onPointerDownOutside?: (event: Event) => void;
}
export interface SelectItemProps extends ViewProps {
  value: string;
  disabled?: boolean;
  /** The label shown in Select.Value and used for typeahead (default: the strings among the children, else the value). */
  textValue?: string;
}
type Focus = 'selected' | 'first' | 'last';
class SelectState extends PopupState<SelectProps, Focus> {
  readonly value: Controllable<string | undefined>;
  /** value → the text of each option seen so far (Select.Value shows the chosen one); a counter makes them reactive, so 500 options stay linear. */
  private readonly labels = new Map<string, string>();
  private readonly learned = signal(0);
  labelOf(value: string): string | undefined { void this.learned.value; return this.labels.get(value); }
  constructor(props: SelectProps) {
    super(props, 'select', 'selected');
    this.value = new Controllable<string | undefined>(() => props.value, props.defaultValue, () => props.onValueChange as ((value: string | undefined) => void) | undefined);
  }
  learn(value: string, label: string): void {
    if (this.labels.get(value) === label) return;
    this.labels.set(value, label); this.learned.value = this.learned.peek() + 1;
  }
}
const SelectContext = createContext<SelectState | undefined>(undefined);
const ListContext = createContext<PopupList | undefined>(undefined);
const Collecting = createContext(false);
function state(part: string): SelectState {
  const value = SelectContext.value;
  if (value === undefined) throw new Error(part + ' must be inside <Select>');
  return value;
}
export function Select(p: SelectProps): Child {
  return later(() => SelectContext.Provider({ value: new SelectState(p), get children() { return p.children; } }));
}
function Trigger(p: ButtonProps): Child {
  return later(() => {
    const s = state('Select.Trigger');
    const use = [track(s.trigger), labelled(s.label, p.id ?? s.triggerId)];
    const click = (): void => { if (s.open.peek()) s.open.set(false); else s.show('selected'); };
    const keyDown = (event: Event): void => {
      const key = (event as KeyboardEvent).key;
      if (key === 'ArrowDown' || key === 'Enter' || key === ' ') { event.preventDefault(); s.show(key === 'ArrowDown' && s.value.peek() === undefined ? 'first' : 'selected'); }
      else if (key === 'ArrowUp') { event.preventDefault(); s.show(s.value.peek() === undefined ? 'last' : 'selected'); }
    };
    const controls = (): string | undefined => s.open.value ? s.controls.value : undefined, required = (): true | undefined => s.props.required ? true : undefined;
    const dataState = (): string => openState(s.open.value), placeholder = (): '' | undefined => s.value.value === undefined ? '' : undefined;
    // a combobox is no activation role: the trigger is a Tab stop of its own (the built-in button was one by its kind)
    const base = { role: 'combobox' as const, tabIndex: 0 };
    const a11yState = { hasPopup: 'listbox' as const, get expanded() { return s.open.value; }, get controls() { return controls(); }, get required() { return required(); } };
    return renderPart('button', p, {
      base, state: a11yState, id: () => p.id ?? s.triggerId, disabled: () => s.props.disabled,
      attrs: [['data-state', dataState], ['data-disabled', () => flag(s.props.disabled)], ['data-placeholder', placeholder]],
      use, on: { onClick: click, onKeyDown: keyDown },
    });
  });
}
/** The chosen option's label, or the placeholder. */
function Value(p: SelectValueProps): Child {
  return later(() => {
    const s = state('Select.Value');
    const label = expression(() => { const value = s.value.value; return value === undefined ? p.placeholder ?? '' : s.labelOf(value) ?? value; });
    return renderPart('text', p, { children: label });
  });
}
function Content(p: SelectContentProps): Child {
  return later(() => {
    const s = state('Select.Content');
    // Before the first opening the options have not registered: while the chosen value has no label, mount them for that alone
    // (Select.Item renders nothing while Collecting).
    const unlabelled = (): boolean => !s.open.value && s.value.value !== undefined && s.labelOf(s.value.value) === undefined;
    const collect = Show({ get when() { return unlabelled(); }, children: () => View({ style: { display: 'none' }, 'aria-hidden': true,
      children: Collecting.Provider({ value: true, get children() { return p.children; } }) }) });
    return [collect, Show({ get when() { return s.open.value; }, children: () => later(() => {
      const list = new PopupList(false), element = signal<Element | undefined>(undefined), place = anchored(() => s.trigger.value, p), wide = asWide(() => s.trigger.peek(), () => p.style), inner = fitted(p);
      returnFocus(() => element.peek());
      const focusFirst = (content: Element): void => {
        // The items attached before their container (as in Menu): the chosen one, else the first or last enabled one.
        const items = list.roving.items(), chosen = items.find(item => list.items.get(item)?.value === s.value.peek());
        const target = s.focus === 'last' ? items[items.length - 1] : s.focus === 'selected' && chosen ? chosen : items[0];
        (target ?? content).focus();
      };
      const use = [track(element), labelled(s.controls, p.id ?? s.contentId), list.roving, list.search(),
        place.use, wide.use, dismiss(closer(() => s.open.set(false), p), { inside: () => [s.trigger.peek()] }),
        focusFirst,
        (content: Element): void => { const key = (event: Event): void => { if ((event as KeyboardEvent).key === 'Tab') { event.preventDefault(); s.open.set(false); } }; content.addEventListener('keydown', key); defer(() => content.removeEventListener('keydown', key)); }];
      const dataState = (): string => openState(s.open.value);
      const base = { role: 'listbox' as const, tabIndex: -1 }, a11yState = { get labelledBy() { return s.label.value; } };
      return Portal({ children: ListContext.Provider({ value: list, children: renderPart('view', p, {
        base, state: a11yState, id: () => p.id ?? s.contentId,
        attrs: [['data-state', dataState], ...place.attrs],
        use, ...inner, style: () => ({ ...inner.style?.(), ...wide.style() }),
      }) }) });
    }) })];
  });
}
function Item(p: SelectItemProps): Child {
  return later(() => {
    const s = state('Select.Item'), list = ListContext.value;
    if (list === undefined && !Collecting.value) throw new Error('Select.Item must be inside Select.Content');
    const label = (): string => p.textValue ?? (textOf(p.children) || p.value), selected = (): boolean => s.value.value === p.value;
    effect(() => s.learn(p.value, label()));
    if (list === undefined) return null;
    const choose = (): void => { if (p.disabled) return; s.value.set(p.value); s.open.set(false); };
    const use = [list.roving.item, list.register(label, () => !!p.disabled, p.value)];
    const keyDown = (event: Event): void => { const key = (event as KeyboardEvent).key; if (key === 'Enter' || (key === ' ' && !list.typing())) { event.preventDefault(); choose(); } };
    const dataState = (): string => selected() ? 'checked' : 'unchecked';
    const base = { role: 'option' as const, tabIndex: -1 };
    const a11yState = { get selected() { return selected(); }, get disabled() { return p.disabled ? 'focusable' as const : undefined; } };
    return renderPart('view', p, {
      base, state: a11yState,
      attrs: [['data-state', dataState], ['data-disabled', () => flag(p.disabled)], ['data-value', () => p.value]],
      use, on: { onClick: choose, onKeyDown: keyDown },
    });
  });
}
Select.Trigger = Trigger;
Select.Value = Value;
Select.Content = Content;
Select.Item = Item;
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
type TextProps = BaseTextProps & import('./shared.js').Delegation;

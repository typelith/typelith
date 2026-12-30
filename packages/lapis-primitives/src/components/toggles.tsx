/** Checkbox, Switch and RadioGroup: buttons with checked state, Space to toggle, data-state for styling. */
import { createContext, Show, type Child, type ViewProps as BaseViewProps, type Element, type Event, type KeyboardEvent } from '@lapisui/core';
import { type ButtonProps as BaseButtonProps } from './button.js';
import { computed, defer, signal } from '@lapisui/core/signals';
import { Controllable, renderPart, flag, later } from './shared.js';
import { rovingFocus } from './behaviors.js';
import type { RovingFocus } from './behaviors.js';

export type CheckedState = boolean | 'indeterminate';
export interface CheckboxProps extends Omit<ButtonProps, 'autofocus'> {
  checked?: CheckedState;
  defaultChecked?: CheckedState;
  onCheckedChange?: (checked: CheckedState) => void;
  disabled?: boolean;
  required?: boolean;
}
function checkedState(value: CheckedState): string { return value === 'indeterminate' ? 'indeterminate' : value ? 'checked' : 'unchecked'; }
const CheckboxContext = createContext<Controllable<CheckedState> | undefined>(undefined);
/** role="checkbox": click or Space toggles (indeterminate → checked); Enter does nothing (WAI-ARIA). */
export function Checkbox(p: CheckboxProps): Child {
  return later(() => {
    const checked = new Controllable<CheckedState>(() => p.checked, p.defaultChecked ?? false, () => p.onCheckedChange);
    const toggle = (): void => { if (!p.disabled) checked.set(checked.peek() === 'indeterminate' ? true : !checked.peek()); };
    const key = (event: Event): void => {
      const key = (event as KeyboardEvent).key;
      if (key === 'Enter') event.preventDefault();
      else if (key === ' ') { event.preventDefault(); toggle(); }
    };
    const aria = (): boolean | 'mixed' => { const v = checked.value; return v === 'indeterminate' ? 'mixed' : v; }, required = (): true | undefined => p.required ? true : undefined;
    const base = { role: 'checkbox' as const }, state = { get checked() { return aria(); }, get required() { return required(); } };
    return CheckboxContext.Provider({ value: checked, children: renderPart('button', p, {
      base, state, disabled: () => p.disabled,
      attrs: [['data-state', () => checkedState(checked.value)], ['data-disabled', () => flag(p.disabled)]],
      on: { onClick: toggle, onKeyDown: key },
    }) });
  });
}
/** Shown while the checkbox is checked or indeterminate. */
function CheckboxIndicator(p: ViewProps): Child {
  return later(() => {
    const checked = CheckboxContext.value;
    if (checked === undefined) throw new Error('Checkbox.Indicator must be inside <Checkbox>');
    return Show({ get when() { return checked.value !== false; }, children: () => renderPart('view', p, { attrs: [['data-state', () => checkedState(checked.value)]] }) });
  });
}
Checkbox.Indicator = CheckboxIndicator;

export interface SwitchProps extends Omit<ButtonProps, 'autofocus'> { checked?: boolean; defaultChecked?: boolean; onCheckedChange?: (checked: boolean) => void; disabled?: boolean; required?: boolean }
const SwitchContext = createContext<Controllable<boolean> | undefined>(undefined);
/** role="switch": click, Space or Enter toggles. */
export function Switch(p: SwitchProps): Child {
  return later(() => {
    const checked = new Controllable<boolean>(() => p.checked, p.defaultChecked ?? false, () => p.onCheckedChange);
    const toggle = (): void => { if (!p.disabled) checked.set(!checked.peek()); };
    const key = (event: Event): void => { const key = (event as KeyboardEvent).key; if (key === ' ' || key === 'Enter') { event.preventDefault(); toggle(); } };
    const required = (): true | undefined => p.required ? true : undefined, dataState = (): string => checked.value ? 'checked' : 'unchecked';
    const base = { role: 'switch' as const }, state = { get checked() { return checked.value; }, get required() { return required(); } };
    return SwitchContext.Provider({ value: checked, children: renderPart('button', p, {
      base, state, disabled: () => p.disabled,
      attrs: [['data-state', dataState], ['data-disabled', () => flag(p.disabled)]],
      on: { onClick: toggle, onKeyDown: key },
    }) });
  });
}
function Thumb(p: ViewProps): Child {
  return later(() => {
    const checked = SwitchContext.value;
    if (checked === undefined) throw new Error('Switch.Thumb must be inside <Switch>');
    const dataState = (): string => checked.value ? 'checked' : 'unchecked';
    return renderPart('view', p, { attrs: [['data-state', dataState]] });
  });
}
Switch.Thumb = Thumb;

export interface RadioGroupProps extends ViewProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  required?: boolean;
  orientation?: 'horizontal' | 'vertical';
  /** Arrow keys wrap around (default true). */
  loop?: boolean;
}
export interface RadioGroupItemProps extends Omit<ButtonProps, 'autofocus'> { value: string; disabled?: boolean }
class RadioState {
  readonly value: Controllable<string | undefined>;
  readonly roving: RovingFocus;
  /** Where Tab enters the group: the checked item, or the first one that can be used. */
  readonly entry = computed(() => this.roving.entry(item => this.values.get(item) === this.value.value));
  readonly values = new Map<Element, string>();
  constructor(readonly props: RadioGroupProps) {
    this.value = new Controllable<string | undefined>(() => props.value, props.defaultValue, () => props.onValueChange as ((value: string | undefined) => void) | undefined);
    // Arrow keys move focus and check the focused radio (WAI-ARIA radio group).
    this.roving = rovingFocus({ orientation: props.orientation ?? 'both', loop: props.loop, skip: item => this.disabled.get(item)?.() ?? false, onMove: item => { const v = this.values.get(item); if (v !== undefined) this.value.set(v); } });
  }
  readonly disabled = new Map<Element, () => boolean>();
}
const RadioContext = createContext<RadioState | undefined>(undefined);
/** role="radiogroup": one checked item; Tab enters at the checked item (or the first), arrows move and check. */
export function RadioGroup(p: RadioGroupProps): Child {
  return later(() => {
    const s = new RadioState(p);
    const base = { role: 'radiogroup' as const };
    const state = { get orientation() { return p.orientation; }, get required() { return p.required ? true : undefined; }, get disabled() { return p.disabled ? 'focusable' as const : undefined; } };
    return RadioContext.Provider({ value: s, children: renderPart('view', p, {
      base, state,
      attrs: [['data-disabled', () => flag(p.disabled)]],
      use: [s.roving],
    }) });
  });
}
const ItemContext = createContext<(() => boolean) | undefined>(undefined);
function RadioItem(p: RadioGroupItemProps): Child {
  return later(() => {
    const s = RadioContext.value;
    if (s === undefined) throw new Error('RadioGroup.Item must be inside <RadioGroup>');
    const checked = (): boolean => s.value.value === p.value, disabled = (): boolean => !!(p.disabled || s.props.disabled);
    const self = signal<Element | undefined>(undefined);
    const tabStop = (): boolean => self.value !== undefined && s.entry.value === self.value;
    const select = (): void => { if (!disabled()) s.value.set(p.value); };
    const key = (event: Event): void => { const key = (event as KeyboardEvent).key; if (key === 'Enter') event.preventDefault(); else if (key === ' ') { event.preventDefault(); select(); } };
    const use = [(element: Element): void => {
      self.value = element; s.values.set(element, p.value);
      s.disabled.set(element, disabled);
      defer(() => { s.values.delete(element); s.disabled.delete(element); });
    }, s.roving.item];
    const dataState = (): string => checked() ? 'checked' : 'unchecked';
    const base = { role: 'radio' as const, get tabIndex() { return tabStop() ? 0 : -1; } }, state = { get checked() { return checked(); } };
    return ItemContext.Provider({ value: checked, children: renderPart('button', p, {
      base, state, disabled,
      attrs: [['data-state', dataState], ['data-disabled', () => flag(disabled())]],
      use, on: { onClick: select, onKeyDown: key },
    }) });
  });
}
/** Shown while its item is checked. */
function RadioIndicator(p: ViewProps): Child {
  return later(() => {
    const checked = ItemContext.value;
    if (checked === undefined) throw new Error('RadioGroup.Indicator must be inside <RadioGroup.Item>');
    return Show({ get when() { return checked(); }, children: () => renderPart('view', p, { attrs: [['data-state', () => 'checked']] }) });
  });
}
RadioGroup.Item = RadioItem;
RadioGroup.Indicator = RadioIndicator;
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;

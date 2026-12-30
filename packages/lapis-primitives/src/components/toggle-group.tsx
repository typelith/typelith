import { createContext, type Child, type Element, type ViewProps as BaseViewProps } from '@lapisui/core';
import { defer } from '@lapisui/core/signals';
import { type ButtonProps as BaseButtonProps } from './button.js';
import { rovingFocus } from './behaviors.js';
import { Controllable, renderPart, later } from './shared.js';
export interface ToggleGroupProps extends ViewProps {
  value?: readonly string[];
  defaultValue?: readonly string[];
  multiple?: boolean;
  onValueChange?: (value: readonly string[]) => void;
}
class Group {
  readonly disabled = new Map<Element, () => boolean>();
  // the arrow keys pass over disabled items (natively they cannot take focus at all)
  readonly focus = rovingFocus({ skip: item => this.disabled.get(item)?.() ?? false });
  readonly value: Controllable<readonly string[]>;
  constructor(readonly props: ToggleGroupProps) {
    this.value = new Controllable(() => props.value, props.defaultValue ?? [], () => props.onValueChange);
  }
}
const context = createContext<Group | undefined>(undefined);
export function ToggleGroup(p: ToggleGroupProps): Child {
  return later(() => {
    const group = new Group(p);
    return context.Provider({ value: group, children: renderPart('view', p, { base: { role: 'group' }, use: [group.focus] }) });
  });
}
ToggleGroup.Item = (p: ButtonProps & { value: string }): Child => later(() => {
  const s = context.value;
  if (!s) throw new Error('ToggleGroup.Item requires ToggleGroup');
  const pressed = (): boolean => s.value.value.includes(p.value), dataState = (): string => pressed() ? 'on' : 'off';
  const toggle = (): void => {
    if (!p.disabled) s.value.set(pressed() ? s.value.peek().filter(x => x !== p.value) : s.props.multiple ? [...s.value.peek(), p.value] : [p.value]);
  };
  const state = { get pressed() { return pressed(); } };
  const known = (element: Element): void => { s.disabled.set(element, () => !!p.disabled); defer(() => { s.disabled.delete(element); }); };
  return renderPart('button', p, { use: [known, s.focus.item], state, disabled: () => p.disabled, attrs: [['data-state', dataState]], on: { onClick: toggle } });
});
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;

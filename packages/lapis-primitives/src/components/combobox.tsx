import { createContext, Input, Portal, Show, type Child, type Event, type Element, type InputElement, type InputProps as BaseInputProps, type KeyboardEvent, type ViewProps as BaseViewProps } from '@lapisui/core';
import { expression } from '@lapisui/core/bridge';
import { effect, signal, untracked } from '@lapisui/core/signals';
import { anchor, dismiss } from './behaviors.js';
import { asWide } from './anchored.js';
import { track } from './dialog.js';
import { Controllable, renderPart, later, uid } from './shared.js';

export interface ComboboxProps {
  options: readonly string[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  /** The text in the field, apart from the chosen value: typing changes it (and opens the list), choosing an option sets both.
   *  Default: the chosen value, again whenever that changes. */
  inputValue?: string;
  onInputValueChange?: (text: string) => void;
  children: Child;
}
class Combo {
  readonly open = signal(false);
  readonly index = signal(0);
  readonly input = signal<Element | undefined>(undefined);
  readonly id = signal(uid('options'));
  /** The highlighted option while the options change: the last one when the list got shorter, -1 when it is empty. */
  get highlighted(): number { return Math.min(this.index.value, this.props.options.length - 1); }
  readonly value: Controllable<string>;
  readonly text: Controllable<string>;
  constructor(readonly props: ComboboxProps) {
    this.value = new Controllable(() => props.value, props.defaultValue ?? '', () => props.onValueChange);
    this.text = new Controllable(() => props.inputValue, this.value.peek(), () => props.onInputValueChange);
    let shown = this.value.peek();
    effect(() => {
      const value = this.value.value;
      if (value !== shown) { shown = value; untracked(() => this.text.set(value)); }
    });
  }
  type(text: string): void {
    this.text.set(text);
    this.index.value = 0;
    this.open.value = true;
  }
  choose(index: number): void {
    const value = this.props.options[index];
    if (value === undefined) return;
    this.value.set(value);
    this.text.set(this.value.peek());
    this.open.value = false;
    this.input.peek()?.focus();
  }
  key(e: KeyboardEvent): void {
    if (e.isComposing || e.defaultPrevented) return;
    const count = this.props.options.length;
    // Tab goes on to the next element; the list does not stay behind
    if (e.key === 'Tab') { this.open.value = false; return; }
    if (e.key === 'Escape' && this.open.peek()) this.open.value = false;
    else if (e.key === 'Enter' && this.open.peek()) this.choose(this.highlighted);
    else if (count && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      this.index.value = this.open.peek() ? (this.highlighted + delta + count) % count : delta > 0 ? 0 : count - 1;
      this.open.value = true;
    } else return;
    e.preventDefault();
  }
}
const context = createContext<Combo | undefined>(undefined);
function combo(): Combo {
  if (!context.value) throw new Error('Combobox part requires Combobox');
  return context.value;
}
export function Combobox(p: ComboboxProps): Child {
  return later(() => context.Provider({ value: new Combo(p), get children() { return p.children; } }));
}
const ComboboxInput = (p: InputProps): Child => later(() => {
  const s = combo();
  const use = [track(s.input)], key = (event: Event): void => s.key(event as KeyboardEvent), open = (): void => { s.open.value = true; };
  const controls = (): string | undefined => s.open.value ? s.id.value : undefined;
  const active = (): string | undefined => s.open.value && s.highlighted >= 0 ? s.id.value + '-' + s.highlighted : undefined;
  const base = { role: 'combobox' as const }, state = { get expanded() { return s.open.value; }, get controls() { return controls(); }, get activeDescendant() { return active(); } };
  return renderPart('input', p, { base, state, use,
    on: { onKeyDown: key, onClick: open }, value: () => s.text.value, input: event => s.type((event.currentTarget as InputElement).value),
  });
});
Combobox.Input = ComboboxInput;
Combobox.Popup = (p: ViewProps): Child => later(() => {
  const s = combo();
  if (p.id) s.id.value = p.id;
  return Show({ get when() { return s.open.value; }, children: () => {
    const wide = asWide(() => s.input.peek(), () => p.style);
    const use = [anchor(() => s.input.value), wide.use, dismiss(() => { s.open.value = false; }, { inside: () => [s.input.peek()] })];
    const base = { role: 'listbox' as const };
    return Portal({ children: renderPart('view', p, { base, id: () => s.id.value, use, style: wide.style, children: p.children }) });
  } });
});
const ComboboxOption = (p: ViewProps & { index: number }): Child => later(() => {
  const s = combo();
  const children = p.children ?? expression(() => s.props.options[p.index]), selected = (): boolean => s.value.value === s.props.options[p.index];
  const highlighted = (): '' | undefined => s.highlighted === p.index ? '' : undefined;
  const choose = (): void => s.choose(p.index), hover = (): void => { s.index.value = p.index; };
  const base = { role: 'option' as const }, state = { get selected() { return selected(); } };
  return renderPart('view', p, { base, state, id: () => s.id.value + '-' + p.index, children,
    attrs: [['data-state', () => selected() ? 'checked' : 'unchecked'], ['data-highlighted', highlighted]], on: { onClick: choose, onPointerEnter: hover } });
});
Combobox.Option = ComboboxOption;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
type InputProps = BaseInputProps & import('./shared.js').Delegation;

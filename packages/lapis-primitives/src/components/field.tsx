import { createContext, Input, type Child, type Event, type InputProps as BaseInputProps, type KeyboardEvent, type TextProps as BaseTextProps, type ViewProps as BaseViewProps, type InputElement, type Element } from '@lapisui/core';
import { elementKind } from '@lapisui/core/bridge';
import { signal } from '@lapisui/core/signals';
import { labelled, track } from './dialog.js';
import { renderPart, later, uid } from './shared.js';

export interface FieldProps extends ViewProps { invalid?: boolean; required?: boolean; disabled?: boolean }
class FieldState {
  readonly input = signal<Element | undefined>(undefined);
  readonly label = signal<string | undefined>(undefined);
  readonly description = signal<string | undefined>(undefined);
  readonly error = signal<string | undefined>(undefined);
  constructor(readonly props: FieldProps) {}
}
const context = createContext<FieldState | undefined>(undefined);
function field(): FieldState {
  if (!context.value) throw new Error('Field part requires Field');
  return context.value;
}
export function Field(p: FieldProps): Child {
  return later(() => context.Provider({ value: new FieldState(p), children: renderPart('view', p, { base: { role: 'group' } }) }));
}
export function Label(p: TextProps & { target?: () => InputElement | undefined }): Child {
  return later(() => {
    const state = context.value, id = p.id ?? uid('label');
    const use = state ? [labelled(state.label, id)] : [], focus = (): void => (p.target?.() ?? state?.input.peek())?.focus();
    return renderPart('text', p, { id: () => id, use, on: { onClick: focus } });
  });
}
function message(p: TextProps, error: boolean): Child {
  return later(() => {
    const state = field(), id = p.id ?? uid(error ? 'error' : 'description');
    const use = [labelled(error ? state.error : state.description, id)];
    const base = error ? { role: 'alert' as const } : undefined;
    return renderPart('text', p, { base, id: () => id, use });
  });
}
Field.Description = (p: TextProps): Child => message(p, false);
const FieldError = (p: TextProps): Child => message(p, true);
Field.Error = FieldError;
Field.Label = Label;
const FieldInput = (p: InputProps): Child => later(() => {
  const s = field();
  const use = [track(s.input)], errorMessage = (): string | undefined => s.props.invalid ? s.error.value : undefined;
  const state = { get labelledBy() { return s.label.value; }, get describedBy() { return s.description.value; }, get invalid() { return s.props.invalid; },
    get required() { return s.props.required; }, get errorMessage() { return errorMessage(); } };
  return renderPart('input', p, {
    disabled: () => s.props.disabled || p.disabled,
    use, state,
  });
});
Field.Input = FieldInput;

export interface FormProps extends ViewProps { onSubmit: () => void }
/** Enter in a single-line field submits, as in HTML; in a text area it is a line break, on a button it activates the button. */
export function Form(p: FormProps): Child {
  const submit = (event: Event): void => {
    const key = event as KeyboardEvent;
    if (key.isComposing || key.key !== 'Enter' || key.defaultPrevented || !key.target || elementKind(key.target) !== 'input') return;
    key.preventDefault();
    p.onSubmit();
  };
  return renderPart('view', p, { base: { role: 'form' }, on: { onKeyDown: submit } });
}
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
type TextProps = BaseTextProps & import('./shared.js').Delegation;
type InputProps = BaseInputProps & import('./shared.js').Delegation;

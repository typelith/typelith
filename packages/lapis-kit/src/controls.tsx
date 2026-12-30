import { createContext, Icon, Input as BaseInput, TextArea as BaseTextArea, View, type InputProps as BaseInputProps, type TextAreaProps as BaseTextAreaProps } from '@lapisui/core';
import type { Child, ClassValue } from '@lapisui/core';
import { expression, lazyChild } from '@lapisui/core/bridge';
import * as P from '@lapisui/primitives';
import { Button as BaseButton, type ButtonProps as BaseButtonProps } from '@lapisui/primitives';
import type { PropsOf } from './props.js';
import { buttonVariants, checkVariants, inputVariants, sliderVariants, switchVariants } from './recipes.js';
import { overridesOf, part } from './overrides.js';

// The defaults of the parts used alone; overridden, each reads its recipe where it renders (S4).
const plain = { check: checkVariants(), toggle: switchVariants(), input: inputVariants(), slider: sliderVariants() };
const check = (): ReturnType<typeof checkVariants> => { const o = overridesOf('Checkbox'); return o === undefined ? plain.check : checkVariants(undefined, o); };
const toggle = (): ReturnType<typeof switchVariants> => { const o = overridesOf('Switch'); return o === undefined ? plain.toggle : switchVariants(undefined, o); };
const input = (): ClassValue => { const o = overridesOf('Input'); return o === undefined ? plain.input : inputVariants(undefined, o); };
const slider = (): ReturnType<typeof sliderVariants> => { const o = overridesOf('Slider'); return o === undefined ? plain.slider : sliderVariants(undefined, o); };

export interface ButtonProps extends BaseButtonProps {
  variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive';
  size?: 'sm' | 'md' | 'lg' | 'icon';
}
export function Button(p: ButtonProps): Child {
  return <BaseButton {...p} class={buttonVariants(p, overridesOf('Button'))} />;
}
/** An icon-only button: `label` is its accessible name (`aria-label`). */
export interface IconButtonProps extends ButtonProps { label: string }
export function IconButton(p: IconButtonProps): Child {
  return <Button aria-label={p.label} {...p} size={p.size ?? 'icon'} />;
}
export interface InputProps extends BaseInputProps {}
export function Input(p: InputProps): Child {
  return <BaseInput {...p} class={inputVariants(p, overridesOf('Input'))} />;
}
export interface TextAreaProps extends BaseTextAreaProps {}
export function TextArea(p: TextAreaProps): Child {
  return <BaseTextArea {...p} class={inputVariants({ multiline: true, class: p.class }, overridesOf('Input'))} />;
}

export interface CheckboxClasses { root?: ClassValue; indicator?: ClassValue }
export interface CheckboxProps extends P.CheckboxProps { classes?: CheckboxClasses }
/** A tick, or a dash while indeterminate: the state is that of the indicator around them. */
const marks = (): Child => [<Icon name="check" class={part('check')} />, <Icon name="minus" class={part('minus')} />];
export function Checkbox(p: CheckboxProps): Child {
  const indicator = p.children ?? <P.Checkbox.Indicator class={checkVariants(p, overridesOf('Checkbox')).indicator}>{marks()}</P.Checkbox.Indicator>;
  return <P.Checkbox {...p} class={checkVariants(p, overridesOf('Checkbox')).root}>{indicator}</P.Checkbox>;
}
Checkbox.Indicator = (p: PropsOf<typeof P.Checkbox.Indicator>): Child => <P.Checkbox.Indicator {...p} class={[check().indicator, p.class]}>{p.children ?? marks()}</P.Checkbox.Indicator>;

export interface SwitchClasses { root?: ClassValue; thumb?: ClassValue }
export interface SwitchProps extends P.SwitchProps { classes?: SwitchClasses }
export function Switch(p: SwitchProps): Child {
  const thumb = p.children ?? <P.Switch.Thumb class={switchVariants(p, overridesOf('Switch')).thumb} />;
  return <P.Switch {...p} class={switchVariants(p, overridesOf('Switch')).root}>{thumb}</P.Switch>;
}
Switch.Thumb = (p: PropsOf<typeof P.Switch.Thumb>): Child => <P.Switch.Thumb {...p} class={[toggle().thumb, p.class]} />;

export interface SliderClasses { root?: ClassValue; track?: ClassValue; range?: ClassValue; thumb?: ClassValue }
/** `label`: the accessible name of the default thumb. */
export interface SliderProps extends P.SliderProps { classes?: SliderClasses; label?: string }
export function Slider(p: SliderProps): Child {
  const children = p.children ?? [
    <P.Slider.Track class={sliderVariants(p, overridesOf('Slider')).track}><P.Slider.Range class={sliderVariants(p, overridesOf('Slider')).range} /></P.Slider.Track>,
    <P.Slider.Thumb aria-label={p.label} class={sliderVariants(p, overridesOf('Slider')).thumb} />,
  ];
  return <P.Slider {...p} class={sliderVariants(p, overridesOf('Slider')).root}>{children}</P.Slider>;
}
Slider.Track = (p: PropsOf<typeof P.Slider.Track>): Child => <P.Slider.Track {...p} class={[slider().track, p.class]} />;
const SliderRange = (p: PropsOf<typeof P.Slider.Range>): Child => <P.Slider.Range {...p} class={[slider().range, p.class]} />;
Slider.Range = SliderRange;
Slider.Thumb = (p: PropsOf<typeof P.Slider.Thumb>): Child => <P.Slider.Thumb {...p} class={[slider().thumb, p.class]} />;

export interface ToggleGroupProps extends P.ToggleGroupProps {}
export function ToggleGroup(p: ToggleGroupProps): Child { return <P.ToggleGroup {...p} class={[part('group'), p.class]} />; }
ToggleGroup.Item = (p: PropsOf<typeof P.ToggleGroup.Item>): Child => <P.ToggleGroup.Item {...p} class={[part('option'), p.class]} />;

export interface RadioGroupProps extends P.RadioGroupProps {}
export function RadioGroup(p: RadioGroupProps): Child { return <P.RadioGroup {...p} class={[part('column'), p.class]} />; }
RadioGroup.Item = (p: PropsOf<typeof P.RadioGroup.Item>): Child => {
  const children = [<View class={part('circle')} />, p.children];
  return <P.RadioGroup.Item {...p} class={[part('radio'), p.class]}>{children}</P.RadioGroup.Item>;
};
/** The dot in the circle of a chosen item. */
RadioGroup.Indicator = (p: PropsOf<typeof P.RadioGroup.Indicator>): Child => <P.RadioGroup.Indicator {...p} class={[part('dot'), p.class]} />;

/** The content of a value in a list, and the tick of the chosen one. */
const chosen = (content: Child): Child => [content, <Icon name="check" class={part('chosen')} />];
export interface SelectProps extends P.SelectProps {}
export function Select(p: SelectProps): Child { return P.Select(p); }
Select.Trigger = (p: PropsOf<typeof P.Select.Trigger>): Child => {
  const children = [p.children, <Icon name="chevron-down" class={part('down')} />];
  return <P.Select.Trigger {...p} class={[part('trigger'), p.class]}>{children}</P.Select.Trigger>;
};
Select.Value = (p: PropsOf<typeof P.Select.Value>): Child => <P.Select.Value {...p} class={[part('value'), p.class]} />;
Select.Content = (p: PropsOf<typeof P.Select.Content>): Child => <P.Select.Content {...p} class={[part('popup'), p.class]} />;
Select.Item = (p: PropsOf<typeof P.Select.Item>): Child => {
  const children = chosen(p.children);
  return <P.Select.Item {...p} class={[part('item'), part('choice'), p.class]}>{children}</P.Select.Item>;
};

export interface ComboboxProps extends P.ComboboxProps {}
const options = createContext<() => readonly string[]>(() => []);
export function Combobox(p: ComboboxProps): Child { return lazyChild(() => options.Provider({ value: () => p.options, children: P.Combobox(p) })); }
const ComboboxInput = (p: PropsOf<typeof P.Combobox.Input>): Child => <P.Combobox.Input {...p} class={[input(), p.class]} />;
Combobox.Input = ComboboxInput;
Combobox.Popup = (p: PropsOf<typeof P.Combobox.Popup>): Child => <P.Combobox.Popup {...p} class={[part('popup'), p.class]} />;
const ComboboxOption = (p: PropsOf<typeof P.Combobox.Option>): Child => lazyChild(() => {
  const list = options.value, children = chosen(p.children ?? expression(() => list()[p.index]));
  return <P.Combobox.Option {...p} class={[part('item'), part('choice'), p.class]}>{children}</P.Combobox.Option>;
});
Combobox.Option = ComboboxOption;

export interface FormProps extends P.FormProps {}
export const Form = (p: PropsOf<typeof P.Form>): Child => <P.Form {...p} class={[part('form'), p.class]} />;
export interface FieldProps extends P.FieldProps {}
export function Field(p: FieldProps): Child { return <P.Field {...p} class={[part('column'), p.class]} />; }
export const Label: typeof P.Label = (p: PropsOf<typeof P.Label>): Child => <P.Label {...p} class={[part('label'), p.class]} />;
Field.Label = Label;
const FieldInput = (p: PropsOf<typeof P.Field.Input>): Child => <P.Field.Input {...p} class={[input(), p.class]} />;
Field.Input = FieldInput;
Field.Description = (p: PropsOf<typeof P.Field.Description>): Child => <P.Field.Description {...p} class={[part('hint'), p.class]} />;
const FieldError = (p: PropsOf<typeof P.Field.Error>): Child => <P.Field.Error {...p} class={[part('error'), p.class]} />;
Field.Error = FieldError;

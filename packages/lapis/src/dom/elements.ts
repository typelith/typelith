import { ElementView } from '../runtime/runtime.js';
import type { ElementProps } from '../runtime/runtime.js';
import type { Child, ViewProps, TextProps, ImageProps, IconProps, InputProps, TextAreaProps, ScrollProps, LinkProps } from '../types.js';
export function View(props: ViewProps): Child { return new ElementView('view', props as ElementProps); }
export function Text(props: TextProps): Child { return new ElementView('text', props as ElementProps); }
export function Image(props: ImageProps): Child { return new ElementView('image', props as ElementProps); }
export function Icon(props: IconProps): Child { return new ElementView('icon', props as ElementProps); }
export function Input(props: InputProps): Child { return new ElementView('input', props as ElementProps); }
export function TextArea(props: TextAreaProps): Child { return new ElementView('textarea', props as ElementProps); }
export function Scroll(props: ScrollProps): Child { return new ElementView('scroll', props as ElementProps); }
/** A link: `a` on the Web; natively a `Text` with role link, focusable, the pointer cursor, activated by click and Enter. */
export function Link(props: LinkProps): Child { return new ElementView('link', props as ElementProps); }

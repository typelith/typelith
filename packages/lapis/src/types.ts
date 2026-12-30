import type { Attachment } from './runtime/attachments.js';
import type { Element, ViewElement, TextElement, ImageElement, IconElement, InputElement, TextAreaElement, ScrollElement, Event, MouseEvent, PointerEvent, KeyboardEvent, InputEvent, CompositionEvent, ClipboardEvent, FocusEvent, WheelEvent } from './dom/dom-types.js';
import type { InputFilter } from './text-input/filters.js';
import type { ImageSource } from './graphics/assets.js';
import type { Signal } from './signals/index.js';
import type { RenderView } from './runtime/runtime.js';
// Accessibility is an attachment: use={[a11y({ role, label, … })]}; the aria names stay exported for queries and the semantics core.
import type { AriaRole } from './a11y/aria.js';
export type { AriaRole, AriaAttributeName } from './a11y/aria.js';
export type Component<P = {}> = (props: P) => Child;
export type Child = RenderView | string | number | boolean | null | undefined | readonly Child[];
export type Ref<T> = Signal<T | undefined> | ((element: T) => void);
/**
 * The 18 props of every built-in element and component part: class / style / ref / children /
 * use / id and the raw host events. Accessibility (`a11y()`), recognised presses (`press()`), context menus (`contextMenu()`), focus
 * within a subtree (`focusWithin()`) and keyboard avoidance (`avoidKeyboard()`) are attachments in `use`; `clipPath` / `clipRule` are style.
 */
export interface BaseProps<T extends Element> {
  style?: import('./styling/style.js').CSSProperties | undefined;
  use?: Attachment<T> | readonly Attachment<T>[] | undefined; class?: import('./styling/class.js').ClassValue | undefined; ref?: Ref<T> | undefined; id?: string | undefined; children?: Child | undefined;
  /** High-frequency base accessibility & focus props (Layer 0; composite widget ARIA states use `use={[a11y({ … })]}`). */
  role?: AriaRole | undefined; tabIndex?: number | undefined; 'aria-label'?: string | undefined; 'aria-hidden'?: boolean | undefined;
  /** The only activation event: pointers, Enter / Space and the screen reader's click (a keyboard click has `detail` 0). */
  onClick?: ((event: MouseEvent<T>) => void) | undefined;
  onPointerDown?: ((event: PointerEvent<T>) => void) | undefined; onPointerMove?: ((event: PointerEvent<T>) => void) | undefined; onPointerUp?: ((event: PointerEvent<T>) => void) | undefined;
  onPointerEnter?: ((event: PointerEvent<T>) => void) | undefined; onPointerLeave?: ((event: PointerEvent<T>) => void) | undefined; onPointerCancel?: ((event: PointerEvent<T>) => void) | undefined;
  onKeyDown?: ((event: KeyboardEvent<T>) => void) | undefined; onKeyUp?: ((event: KeyboardEvent<T>) => void) | undefined;
  onFocus?: ((event: FocusEvent<T>) => void) | undefined; onBlur?: ((event: FocusEvent<T>) => void) | undefined; onWheel?: ((event: WheelEvent<T>) => void) | undefined;
}
export interface ViewProps extends BaseProps<ViewElement> {}
export interface TextProps extends BaseProps<TextElement> {}
/** `<Link>`: an inline span (or, outside a `Text`, a paragraph) with link semantics — role link, focusable, the pointer
 *  cursor; activated by a click or Enter (not Space). `href`: a relative or same-origin URL goes to the app's `Navigation` after the click
 *  handlers (unless one called `preventDefault()`); an external one opens in the system (Web: the browser; native: once `lith:open_url`
 *  exists, G-HOST-005). `disabled`: aria-disabled, not focusable, not activated. */
export interface LinkProps extends BaseProps<TextElement> { href?: string | undefined; disabled?: boolean | undefined }
export interface ImageProps extends BaseProps<ImageElement> { /** static URI, data: URL, Blob or ImageLoader */ src?: ImageSource | undefined; alt?: string | undefined; onLoad?: ((event: Event<ImageElement>) => void) | undefined; onError?: ((event: Event<ImageElement>) => void) | undefined }
export interface IconProps extends BaseProps<IconElement> { name: string; size?: number | undefined }
/** Text editing props shared by Input and TextArea (names are the DOM ones). */
export interface TextFieldProps<T extends InputElement> extends BaseProps<T> {
  /** Controlled value: the business value's authority. */
  value?: string | undefined;
  /** Uncontrolled initial value: without `value` the platform snapshot is the value. */
  defaultValue?: string | undefined;
  placeholder?: string | undefined; disabled?: boolean | undefined; readOnly?: boolean | undefined;
  /** UTF-16 code units, like the DOM; the composition does not count and is cut on commit. */
  maxLength?: number | undefined; autofocus?: boolean | undefined;
  inputMode?: 'none' | 'text' | 'decimal' | 'numeric' | 'tel' | 'search' | 'email' | 'url' | undefined;
  enterKeyHint?: 'enter' | 'done' | 'go' | 'next' | 'previous' | 'search' | 'send' | undefined;
  autoComplete?: string | undefined;
  autoCapitalize?: 'off' | 'none' | 'on' | 'sentences' | 'words' | 'characters' | undefined;
  autoCorrect?: boolean | undefined; spellCheck?: boolean | undefined;
  /** iOS UITextInputPasswordRules description (other platforms ignore it). */
  passwordRules?: string | undefined;
  /** Declarative synchronous filters (`@lapisui/core/input`). */
  filter?: readonly InputFilter[] | undefined;
  /** Not cancelable natively; browser semantics on the Web. */
  onBeforeInput?: ((event: InputEvent<T>) => void) | undefined;
  onInput?: ((event: InputEvent<T>) => void) | undefined;
  onChange?: ((event: Event<T>) => void) | undefined;
  onCompositionStart?: ((event: CompositionEvent<T>) => void) | undefined;
  onCompositionUpdate?: ((event: CompositionEvent<T>) => void) | undefined;
  onCompositionEnd?: ((event: CompositionEvent<T>) => void) | undefined;
  onSelectionChange?: ((event: Event<T>) => void) | undefined;
  onCopy?: ((event: ClipboardEvent<T>) => void) | undefined;
  onCut?: ((event: ClipboardEvent<T>) => void) | undefined;
  onPaste?: ((event: ClipboardEvent<T>) => void) | undefined;
}
export interface InputProps extends TextFieldProps<InputElement> { type?: 'text' | 'password' | 'number' | 'email' | 'search' | 'tel' | 'url' | undefined }
export interface TextAreaProps extends TextFieldProps<TextAreaElement> { rows?: number | undefined }
/** `scrollX` / `scrollY`: bind the scroll offset to a MotionValue, two-way. Containers bound to one value scroll together: the one the
 *  user scrolls writes it, the others follow in the same frame (natively; one frame later on the Web), each clamped to its own range. */
export interface ScrollProps extends BaseProps<ScrollElement> { horizontal?: boolean | undefined; onScroll?: ((event: Event<ScrollElement>) => void) | undefined; scrollX?: import('./motion/values.js').MotionValue | undefined; scrollY?: import('./motion/values.js').MotionValue | undefined }

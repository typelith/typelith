/** Compose the part once so the default element and the render callback see the same bindings. */
import { partElement } from './part-element.js';
import { a11y, attachments as layers, type A11yOptions, type ElementProps, type Attachment, type BaseProps, type Child, type CSSProperties, type Element, type Event } from '@lapisui/core';
import { lazyChild, setAttribute } from '@lapisui/core/bridge';
export { interaction as currentHost, setAttribute } from '@lapisui/core/bridge';
import { effect, signal, type Signal } from '@lapisui/core/signals';

let nextId = 0;
/** A document-unique id for aria-* links between parts. */
export function uid(prefix: string): string { return 'lapis-' + prefix + '-' + String(++nextId); }

/** Controlled when `controlled()` is not undefined, otherwise an internal value starting at `initial`; `set` notifies `onChange`. */
export class Controllable<T> {
  private own: Signal<T> | undefined;
  constructor(private readonly controlled: () => T | undefined, private readonly initial: T, private readonly onChange: () => ((value: T) => void) | undefined) {}
  private internal(): Signal<T> {
    if (this.own === undefined) this.own = signal<T>(this.initial);
    return this.own;
  }
  get value(): T { const value = this.controlled(); return value === undefined ? this.internal().value : value; }
  peek(): T { const value = this.controlled(); return value === undefined ? this.internal().peek() : value; }
  set(value: T): void {
    if (Object.is(value as unknown, this.peek() as unknown)) return;
    if (this.controlled() === undefined) this.internal().value = value;
    this.onChange()?.(value);
  }
}

/** The props every part accepts: a real element's class / style / use / ref / id and its event handlers. */
export type MergedPartProps<E extends Element = Element> = BaseProps<E> & {
  readonly partAttributes: NonNullable<ElementProps['htmlAttributes']>;
  readonly disabled?: boolean;
};
export interface Delegation {
  render?: (props: MergedPartProps) => Child;
}
export type PartProps<E extends Element = Element> = BaseProps<E> & Delegation;
type Handler = (event: Event) => void;
const handlerNames = ['onClick', 'onPointerDown', 'onPointerMove', 'onPointerUp', 'onPointerEnter', 'onPointerLeave', 'onPointerCancel',
  'onKeyDown', 'onKeyUp', 'onFocus', 'onBlur', 'onWheel'] as const;
export type HandlerName = (typeof handlerNames)[number];
/** What a part adds for a render delegate (the same attributes, handlers and attachments its JSX element writes). */
export interface Own {
  attrs?: readonly [string, () => string | number | boolean | undefined][];
  /** The part's accessibility defaults (role, tabIndex, a default name): an a11y() layer under the user's `use`. */
  base?: A11yOptions | undefined;
  /** The part's accessibility state (checked, expanded, …; getters): an a11y() layer over the user's `use`. */
  state?: A11yOptions | undefined;
  id?: () => string | undefined;
  value?: () => string;
  /** An input part's own handler of typing, after the user's onInput. */
  input?: ElementProps['onInput'];
  disabled?: () => boolean | undefined;
  /** Replaces the user's children when present. */
  children?: Child;
  use?: readonly Attachment<Element>[];
  /** Typed like the element's own props: `currentTarget` is the part's element. */
  on?: Partial<Pick<BaseProps<Element>, HandlerName>>;
  /** Style properties over the user's. */
  style?: () => CSSProperties | undefined;
}
/** The user's handler first; the component's runs unless the user's called preventDefault (so either can opt out). */
export function compose<E extends Event>(user: ((event: E) => void) | undefined, own: ((event: E) => void) | undefined): ((event: E) => void) | undefined {
  if (user === undefined) return own;
  if (own === undefined) return user;
  return event => { user(event); if (!event.defaultPrevented) own(event); };
}
/** A part's `use`: its accessibility defaults, its own attachments, the user's `use`, then its accessibility state. */
export function partUse<E extends Element>(base: A11yOptions | undefined, own: readonly Attachment<E>[] | undefined, user: Attachment<E> | readonly Attachment<E>[] | undefined, state: A11yOptions | undefined): readonly Attachment<E>[] {
  return layers<E>(base === undefined ? undefined : a11y<E>(base), own, user, state === undefined ? undefined : a11y<E>(state));
}
/** What a delegated part is: its element kind, or a (headless) button. */
export type PartKind = 'view' | 'text' | 'input' | 'button';
export function renderPart<E extends Element>(kind: PartKind, part: PartProps<E>, own: Own): Child {
  const user = part as unknown as PartProps<Element>, extra = own.style;
  const input = user as ElementProps;
  const render = user.render;
  const props = {
    get value() { return own.value ? own.value() : kind === 'input' ? input.value : undefined; },
    get defaultValue() { return kind === 'input' ? input.defaultValue : undefined; },
    get autofocus() { return kind === 'input' ? input.autofocus : undefined; },
    get filter() { return kind === 'input' ? input.filter : undefined; },
    get inputMode() { return kind === 'input' ? input.inputMode : undefined; },
    get enterKeyHint() { return kind === 'input' ? input.enterKeyHint : undefined; },
    get autoComplete() { return kind === 'input' ? input.autoComplete : undefined; },
    get autoCapitalize() { return kind === 'input' ? input.autoCapitalize : undefined; },
    get autoCorrect() { return kind === 'input' ? input.autoCorrect : undefined; },
    get spellCheck() { return kind === 'input' ? input.spellCheck : undefined; },
    get passwordRules() { return kind === 'input' ? input.passwordRules : undefined; },
    get placeholder() { return kind === 'input' ? input.placeholder : undefined; },
    get type() { return kind === 'input' ? input.type : undefined; },
    get readOnly() { return kind === 'input' ? input.readOnly : undefined; },
    get maxLength() { return kind === 'input' ? input.maxLength : undefined; },
    get onInput() { return kind === 'input' ? compose(input.onInput, own.input) : undefined; },
    get onChange() { return kind === 'input' ? input.onChange : undefined; },
    get onBeforeInput() { return kind === 'input' ? input.onBeforeInput : undefined; },
    get onCompositionStart() { return kind === 'input' ? input.onCompositionStart : undefined; },
    get onCompositionUpdate() { return kind === 'input' ? input.onCompositionUpdate : undefined; },
    get onCompositionEnd() { return kind === 'input' ? input.onCompositionEnd : undefined; },
    get onSelectionChange() { return kind === 'input' ? input.onSelectionChange : undefined; },
    get onCopy() { return kind === 'input' ? input.onCopy : undefined; },
    get onCut() { return kind === 'input' ? input.onCut : undefined; },
    get onPaste() { return kind === 'input' ? input.onPaste : undefined; },
    get class() { return user.class; },
    get style() { const mine = extra?.(); return mine === undefined ? user.style : { ...user.style, ...mine }; },
    get id() { return own.id ? own.id() : user.id; },
    get role() { return user.role; },
    get tabIndex() { return user.tabIndex; },
    get 'aria-label'() { return user['aria-label']; },
    get 'aria-hidden'() { return user['aria-hidden']; },
    get disabled() { return own.disabled?.() ?? input.disabled; },
    get children() { return own.children !== undefined ? own.children : user.children; },
    // a delegated button part is a button whatever element the user renders (its role and Tab stop are defaults the user can override)
    get use() {
      const hasUserA11y = 'role' in user || 'tabIndex' in user || 'aria-label' in user || 'aria-hidden' in user;
      const userA11y = hasUserA11y
        ? a11y({
            get role() { return user.role; },
            get tabIndex() { return user.tabIndex; },
            get label() { return user['aria-label']; },
            get hidden() { return user['aria-hidden']; },
          })
        : undefined;
      const attachments = layers<Element>(
        own.base === undefined ? undefined : a11y<Element>(own.base),
        own.use,
        userA11y,
        user.use,
        own.state === undefined ? undefined : a11y<Element>(own.state),
      );
      if (kind !== 'button') return attachments;
      return layers<Element>(a11y({ role: 'button', tabIndex: 0 }), attachments,
        a11y({ get disabled() { return own.disabled?.() ?? input.disabled; }, get autofocus() { return input.autofocus; } }));
    },
    ref: user.ref,
    // the user's data-* props and a direct call's htmlAttributes first, then the part's own
    partAttributes: [...delegatedAttributes(user), ...(user as { htmlAttributes?: ElementProps['htmlAttributes'] }).htmlAttributes ?? [], ...own.attrs ?? []],
  } as ElementProps;
  const handlers = props as unknown as Record<HandlerName, Handler | undefined>, given = user as unknown as Record<HandlerName, Handler | undefined>;
  // Each name's handlers take that name's event (Own.on is typed per name); one loop treats them as plain Event handlers.
  const ownOn = own.on as unknown as Partial<Record<HandlerName, Handler>> | undefined;
  for (const name of handlerNames) {
    let mine = ownOn?.[name];
    // The hosts keep clicks from a disabled button; it can still have the focus it had before, and so get keys.
    if (kind === 'button' && name === 'onKeyDown' && mine !== undefined) { const key = mine; mine = event => { if (!props.disabled) key(event); }; }
    const handler = compose(given[name], mine);
    if (handler !== undefined) handlers[name] = handler;
  }
  if (!render) return partElement(kind, props);
  const child = render(props as MergedPartProps);
  if (!child || typeof child !== 'object' || Array.isArray(child)) throw new Error('render must return a single element');
  return child;
}
type AttributeValue = string | number | boolean | undefined;
/** The data-* props a delegating part was given (the data-* namespace is open; accessibility goes through a11y() in `use`). */
function delegatedAttributes(user: PartProps<Element>): [string, () => AttributeValue][] {
  const out: [string, () => AttributeValue][] = [];
  const given = user as unknown as Record<string, AttributeValue>;
  for (const key of Object.keys(user)) if (key.startsWith('data-')) out.push([key, () => given[key]]);
  return out;
}
/** The `hidden` attribute while `hide()` (a keepMounted panel while inactive; View has no `hidden` prop). */
export function hiddenWhen(hide: () => boolean): Attachment<Element> {
  return element => {
    let previous: string | null = null;
    effect(() => { const value = hide() ? '' : null; if (value !== previous) { previous = value; setAttribute(element, 'hidden', value); } });
  };
}
/** A child built when it mounts, in its own scope (contexts resolve where it is placed, not where it was created). */
export const later = lazyChild;
/** The ids that link the triggers and panels of a component, by their `value`. */
export class PartIds {
  private readonly base: string;
  private readonly slots = new Map<string, Signal<string | undefined>>();
  constructor(prefix: string) { this.base = uid(prefix); }
  /** The id a mounted part registered (a user id wins over the generated one). */
  slot(kind: 'trigger' | 'panel', value: string): Signal<string | undefined> {
    let slot = this.slots.get(kind + ' ' + value);
    if (slot === undefined) this.slots.set(kind + ' ' + value, slot = signal<string | undefined>(undefined));
    return slot;
  }
  // aria-controls / aria-labelledby are lists split at spaces: an id has none
  generated(kind: 'trigger' | 'panel', value: string): string { return this.base + '-' + kind + '-' + encodeURIComponent(value); }
  of(kind: 'trigger' | 'panel', value: string): string { return this.slot(kind, value).value ?? this.generated(kind, value); }
}
/** The state a part gets from the component around it. */
export function need<T>(value: T | undefined, part: string, parent: string): T {
  if (value === undefined) throw new Error(part + ' must be inside ' + parent);
  return value;
}
/** data-state for open / closed parts. */
export function openState(open: boolean): string { return open ? 'open' : 'closed'; }
/** data-disabled: present (empty) when disabled. */
export function flag(on: boolean | undefined): string | undefined { return on ? '' : undefined; }

/** Dialog and the imperative confirm() / alert() built on the same parts. */
import { a11y, createContext, Presence, exit, Portal, portal, Scroll, Text, View, type Child, type TextProps as BaseTextProps, type ViewProps as BaseViewProps, type ClassValue, type Element, type Event, type PointerEvent } from '@lapisui/core';
import { inWindow, setAttribute } from '@lapisui/core/bridge';
import { Button, type ButtonProps as BaseButtonProps } from './button.js';
import { defer, signal, type Signal } from '@lapisui/core/signals';
import { Controllable, currentHost, renderPart, later, need, openState, uid } from './shared.js';
import type { Own } from './shared.js';
import { dismiss, focusTrap } from './behaviors.js';
import type { DismissReason } from './behaviors.js';

export interface DialogProps {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Modal (default): layers below cannot be hit or focused, Tab stays inside, outside presses only through Dialog.Backdrop. */
  modal?: boolean | undefined;
  children?: Child;
}
export interface DialogContentProps extends ViewProps {
  /** Element focused when the dialog opens (default: the first in Tab order, else the content). */
  initialFocus?: () => Element | null | undefined;
  /** Called before closing on Escape / an outside press; preventDefault() keeps the dialog open. */
  onEscapeKeyDown?: (event: Event) => void;
  onPointerDownOutside?: (event: Event) => void;
}
class DialogState {
  readonly open: Controllable<boolean>;
  readonly contentId = uid('dialog');
  readonly controls = signal<string | undefined>(undefined);
  readonly title = signal<string | undefined>(undefined);
  readonly description = signal<string | undefined>(undefined);
  restore: () => void = () => {};
  readonly popup = signal<Element | undefined>(undefined);
  readonly trigger = signal<Element | undefined>(undefined);
  constructor(readonly props: DialogProps) {
    this.open = new Controllable(() => props.open, props.defaultOpen ?? false, () => props.onOpenChange);
  }
  get modal(): boolean { return this.props.modal !== false; }
}
const DialogContext = createContext<DialogState | undefined>(undefined);
/** Remember a part's element in `slot` while it is mounted. */
export function track(slot: Signal<Element | undefined>): (element: Element) => void {
  return element => { slot.value = element; defer(() => { if (slot.peek() === element) slot.value = undefined; }); };
}
/** Registers an id while a labelling part is mounted. */
export function labelled(slot: Signal<string | undefined>, id: string): (element: Element) => void {
  return () => { slot.value = id; defer(() => { if (slot.peek() === id) slot.value = undefined; }); };
}
/** Escape / outside handling shared by the layered contents: the user's handler may preventDefault() to stay open. */
export function closer(close: () => void, p: { onEscapeKeyDown?: (event: Event) => void; onPointerDownOutside?: (event: Event) => void }): (reason: DismissReason, event: Event) => void {
  return (reason, event) => {
    const handler = reason === 'escape' ? p.onEscapeKeyDown : p.onPointerDownOutside;
    if (handler !== undefined) { handler(event); if (event.defaultPrevented) return; }
    close();
  };
}

/** Closes the enclosing dialog (for parts built on Dialog, such as Sheet.Content). */
export function closeDialog(part: string): () => void { const s = need(DialogContext.value, part, '<Dialog>'); return () => s.open.set(false); }
/** `<Dialog open? defaultOpen? onOpenChange? modal?>`: state shared by its parts. */
export function Dialog(p: DialogProps): Child {
  return later(() => DialogContext.Provider({ value: new DialogState(p), get children() { return p.children; } }));
}
/** Button that toggles the dialog. */
function Trigger(p: ButtonProps): Child {
  return later(() => {
    const s = need(DialogContext.value, 'Dialog.Trigger', '<Dialog>');
    const use = [track(s.trigger)], toggle = (): void => s.open.set(!s.open.peek());
    const controls = (): string | undefined => s.open.value ? s.controls.value : undefined, dataState = (): string => openState(s.open.value);
    const a11yState = { hasPopup: 'dialog' as const, get expanded() { return s.open.value; }, get controls() { return controls(); } };
    return renderPart('button', p, { state: a11yState, attrs: [['data-state', dataState]], use, on: { onClick: toggle } });
  });
}
function DialogPortal(p: { children: Child }): Child {
  return later(() => {
    const s = need(DialogContext.value, 'Dialog.Portal', '<Dialog>');
    return Presence({ get present() { return s.open.value; }, children: () => later(() => {
      const host = currentHost(), previous = host.focused();
      return Portal({ modal: s.modal, get children() {
        return later(() => {
          const restore = (): void => {
            const focused = host.focused();
            if (!focused || s.popup.peek()?.contains(focused)) (s.trigger.peek() ?? previous)?.focus();
          };
          defer(restore);
          s.restore = restore;
          return p.children;
        });
      } });
    }) });
  });
}
function phase(element: Element): void {
  exit(() => {
    setAttribute(element, 'data-state', 'closed');
    setAttribute(element, 'data-ending', '');
  }, { onCancel: () => {
    setAttribute(element, 'data-ending', null);
    setAttribute(element, 'data-state', 'open');
  } })(element);
}
function Popup(p: DialogContentProps): Child { return dialogContent(p, 'Dialog.Popup', {}); }
/** What Sheet.Popup adds to the dialog content: the drag (its attachments, pointer handlers and translate) and its data-* state. */
export interface DialogContentExtra {
  use?: Own['use'];
  onPointerDown?: (event: PointerEvent<Element>) => void; onPointerMove?: (event: PointerEvent<Element>) => void;
  onPointerUp?: (event: PointerEvent<Element>) => void; onPointerCancel?: (event: PointerEvent<Element>) => void;
  onPointerLeave?: (event: PointerEvent<Element>) => void;
  style?: Own['style'];
  dismissible?: () => boolean;
  sheet?: { direction: () => string; dragging: () => string | undefined; snap: () => number };
}
export function dialogContent(p: DialogContentProps, name: string, extra: DialogContentExtra): Child {
  return later(() => {
    const s = need(DialogContext.value, name, '<Dialog>');
    const modal = s.modal, close = (): void => { if (extra.dismissible?.() !== false) s.open.set(false); };
    const use = [...extra.use ?? [], track(s.popup), phase, exit(() => s.restore(), { onCancel: () => s.popup.peek()?.focus() }), labelled(s.controls, p.id ?? s.contentId), dismiss(closer(close, p), { inside: () => [s.trigger.peek()], modal }), focusTrap({ initialFocus: p.initialFocus, restoreFocus: false, loop: modal })];
    const dataState = (): string => openState(s.open.value);
    const base = { role: 'dialog' as const, tabIndex: -1 };
    const a11yState = { modal: modal ? true : undefined, get labelledBy() { return s.title.value; }, get describedBy() { return s.description.value; } };
    const sheet = extra.sheet, style = extra.style;
    const own: Own = {
      base, state: a11yState, id: () => p.id ?? s.contentId, use,
      attrs: [['data-state', dataState]],
    };
    const on: Own['on'] = {};
    if (extra.onPointerDown) on.onPointerDown = extra.onPointerDown;
    if (extra.onPointerMove) on.onPointerMove = extra.onPointerMove;
    if (extra.onPointerUp) on.onPointerUp = extra.onPointerUp;
    if (extra.onPointerCancel) on.onPointerCancel = extra.onPointerCancel;
    if (extra.onPointerLeave) on.onPointerLeave = extra.onPointerLeave;
    own.on = on;
    if (sheet !== undefined) own.attrs = [...own.attrs!, ['data-direction', sheet.direction], ['data-dragging', sheet.dragging], ['data-snap', sheet.snap]];
    if (style !== undefined) own.style = style;
    return renderPart('view', p, own);
  });
}
function Backdrop(p: ViewProps): Child {
  return later(() => {
    const s = need(DialogContext.value, 'Dialog.Backdrop', '<Dialog>');
    const dataState = (): string => openState(s.open.value);
    return renderPart('view', p, { use: [phase], attrs: [['data-state', dataState]] });
  });
}
function Title(p: TextProps): Child {
  return later(() => {
    const s = need(DialogContext.value, 'Dialog.Title', '<Dialog>'), id = p.id ?? uid('dialog-title'), use = [labelled(s.title, id)];
    return renderPart('text', p, { id: () => id, use });
  });
}
function Description(p: TextProps): Child {
  return later(() => {
    const s = need(DialogContext.value, 'Dialog.Description', '<Dialog>'), id = p.id ?? uid('dialog-description'), use = [labelled(s.description, id)];
    return renderPart('text', p, { id: () => id, use });
  });
}
/** Button that closes the dialog. */
function Close(p: ButtonProps): Child {
  return later(() => {
    const s = need(DialogContext.value, 'Dialog.Close', '<Dialog>'), close = (): void => s.open.set(false);
    return renderPart('button', p, { on: { onClick: close } });
  });
}
Dialog.Trigger = Trigger;
Dialog.Portal = DialogPortal;
Dialog.Backdrop = Backdrop;
Dialog.Popup = Popup;
Dialog.Title = Title;
Dialog.Description = Description;
Dialog.Close = Close;

// ───────── confirm / alert ─────────

/** Classes of the parts of confirm() / alert() (they render unstyled otherwise). */
export interface AlertClasses { overlay?: ClassValue; content?: ClassValue; title?: ClassValue; description?: ClassValue; actions?: ClassValue; ok?: ClassValue; cancel?: ClassValue }
export interface AlertOptions { title?: string; okLabel?: string; classes?: AlertClasses }
export interface ConfirmOptions extends AlertOptions { cancelLabel?: string }
function alertDialog(message: string, options: ConfirmOptions, cancel: boolean): Promise<boolean> {
  return inWindow(() => openAlert(message, options, cancel)) ?? Promise.resolve(false);
}
function openAlert(message: string, options: ConfirmOptions, cancel: boolean): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    const host = currentHost(), before = host.focused(), previous = before === null ? null : before;
    const classes = options.classes ?? {}, titleId = uid('alert-title'), messageId = uid('alert-message');
    let settled = false, focusFirst: Element | undefined;
    const handle = portal(() => {
      // closed by what it belongs to: the component that asked, or the window
      defer(() => { settled = true; resolve(false); });
      const labelledBy = options.title === undefined ? undefined : titleId;
      const use = [dismiss(reason => { if (reason === 'escape') finish(false); }, { outside: false, modal: true }), focusTrap({ restoreFocus: false, initialFocus: () => focusFirst })];
      const titleText = options.title;
      const title = titleText === undefined ? null : <Text id={titleId} class={classes.title}>{titleText}</Text>;
      const cancelLabel = (options as ConfirmOptions).cancelLabel ?? 'Cancel', okLabel = options.okLabel ?? 'OK';
      const cancelButton = cancel ? <Button class={classes.cancel} ref={element => { focusFirst = element; }} onClick={() => finish(false)}>{cancelLabel}</Button> : null;
      return [
        <View class={classes.overlay} data-state="open" />,
        <View class={classes.content} data-state="open" use={[a11y({ role: 'alertdialog', tabIndex: -1, modal: true, labelledBy, describedBy: messageId }), ...use]}>
          {title}
          <Scroll><Text id={messageId} class={classes.description}>{message}</Text></Scroll>
          <View class={classes.actions}>
            {cancelButton}
            <Button class={classes.ok} ref={element => { if (!cancel) focusFirst = element; }} onClick={() => finish(true)}>{okLabel}</Button>
          </View>
        </View>,
      ];
    }, { modal: true });
    function finish(value: boolean): void {
      if (settled) return;
      settled = true;
      resolve(value);
      void handle[Symbol.asyncDispose]();
      if (previous !== null && host.focused() === null) previous.focus();
    }
  });
}
/** A modal alert dialog with OK and Cancel (focus starts on Cancel; Escape cancels). Resolves true for OK. Call it from an event handler
 *  or a render scope (it opens in that window); after an `await` it opens in the main window, and with every window closed it is false. */
export function confirm(message: string, options: ConfirmOptions = {}): Promise<boolean> { return alertDialog(message, options, true); }
/** A modal alert dialog with OK (Escape also closes). */
export async function alert(message: string, options: AlertOptions = {}): Promise<void> { await alertDialog(message, options, false); }
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
type TextProps = BaseTextProps & import('./shared.js').Delegation;

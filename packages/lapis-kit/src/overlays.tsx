import * as P from '@lapisui/primitives';
import { attachments, Icon, View, type Child, type ViewProps, type ClassValue } from '@lapisui/core';
import { Button, type ButtonProps } from '@lapisui/primitives';
import { inWindow } from '@lapisui/core/bridge';
import type { PropsOf } from './props.js';
import { buttonVariants, dialogVariants, partsVariants, toastVariants } from './recipes.js';
import { buttonClass, dialogSlots, overridesOf, part, windowOverridesOf } from './overrides.js';

export interface DialogProps extends P.DialogProps {}
export function Dialog(p: DialogProps): Child { return P.Dialog(p); }
Dialog.Trigger = (p: PropsOf<typeof P.Dialog.Trigger>): Child => <P.Dialog.Trigger {...p} class={[buttonClass('primary'), p.class]} />;
Dialog.Portal = P.Dialog.Portal;
Dialog.Backdrop = (p: PropsOf<typeof P.Dialog.Backdrop>): Child => <P.Dialog.Backdrop {...p} class={[dialogSlots().overlay, p.class]} />;
Dialog.Popup = (p: PropsOf<typeof P.Dialog.Popup>): Child => <P.Dialog.Popup {...p} class={[dialogSlots().content, p.class]} />;
Dialog.Title = (p: PropsOf<typeof P.Dialog.Title>): Child => <P.Dialog.Title {...p} class={[dialogSlots().title, p.class]} />;
Dialog.Description = (p: PropsOf<typeof P.Dialog.Description>): Child => <P.Dialog.Description {...p} class={[dialogSlots().description, p.class]} />;
Dialog.Close = (p: PropsOf<typeof P.Dialog.Close>): Child => <P.Dialog.Close {...p} class={[buttonClass('secondary'), p.class]} />;

export interface AlertDialogProps extends P.DialogProps {}
export function AlertDialog(p: AlertDialogProps): Child { return P.AlertDialog(p); }
AlertDialog.Trigger = Dialog.Trigger;
AlertDialog.Portal = Dialog.Portal;
AlertDialog.Backdrop = Dialog.Backdrop;
AlertDialog.Popup = (p: PropsOf<typeof P.AlertDialog.Popup>): Child => <P.AlertDialog.Popup {...p} class={[dialogSlots().content, p.class]} />;
AlertDialog.Title = Dialog.Title;
AlertDialog.Description = Dialog.Description;
AlertDialog.Cancel = (p: PropsOf<typeof P.AlertDialog.Cancel>): Child => <P.AlertDialog.Cancel {...p} class={[buttonClass('secondary'), p.class]} />;
AlertDialog.Action = (p: PropsOf<typeof P.AlertDialog.Action>): Child => <P.AlertDialog.Action {...p} class={[buttonClass('primary'), p.class]} />;

export type { AlertOptions, ConfirmOptions, AlertClasses } from '@lapisui/primitives';
// S4: the overrides where the dialog's host is (the caller's render scope, else the window's outermost <UI.Overrides>), read by the
// class getters while it is open.
function skin(options: P.ConfirmOptions): P.ConfirmOptions {
  const dialog = windowOverridesOf('Dialog'), button = windowOverridesOf('Button'), shared = windowOverridesOf('Parts');
  const slots = (): ReturnType<typeof dialogVariants> => dialogVariants(options, dialog());
  const classes: P.AlertClasses = {
    get overlay() { return slots().overlay; }, get content() { return slots().content; }, get title() { return slots().title; },
    get description() { return [slots().description, options.title === undefined && partsVariants(undefined, shared()).message]; }, get actions() { return slots().actions; },
    get ok() { return [buttonVariants(undefined, button()), slots().ok]; },
    get cancel() { return [buttonVariants({ variant: 'secondary' }, button()), slots().cancel]; },
  };
  return { ...options, classes };
}
export function confirm(message: string, options: P.ConfirmOptions = {}): Promise<boolean> {
  return inWindow(() => P.confirm(message, skin(options))) ?? Promise.resolve(false);
}
export function alert(message: string, options: P.AlertOptions = {}): Promise<void> {
  return inWindow(() => P.alert(message, skin(options))) ?? Promise.resolve();
}

export interface SheetProps extends P.SheetProps {}
export function Sheet(p: SheetProps): Child { return P.Sheet(p); }
Sheet.Trigger = Dialog.Trigger;
Sheet.Portal = Dialog.Portal;
Sheet.Backdrop = Dialog.Backdrop;
Sheet.Popup = (p: PropsOf<typeof P.Sheet.Popup>): Child => <P.Sheet.Popup {...p} class={[part('sheet'), p.class]} />;
Sheet.Title = Dialog.Title;
Sheet.Description = Dialog.Description;
Sheet.Close = Dialog.Close;

export interface PopoverProps extends P.PopoverProps {}
export function Popover(p: PopoverProps): Child { return P.Popover(p); }
Popover.Trigger = (p: PropsOf<typeof P.Popover.Trigger>): Child => <P.Popover.Trigger {...p} class={[buttonClass('secondary'), p.class]} />;
Popover.Anchor = P.Popover.Anchor;
/** The gap leaves room for the arrow (half the diagonal of `size-2`) in front of the trigger. */
Popover.Content = (p: PropsOf<typeof P.Popover.Content>): Child => {
  const children = p.fit ? <View class={part('rows')}>{p.children}</View> : p.children;
  return <P.Popover.Content {...p} offset={p.offset ?? 8} class={[part('popup'), p.class]}>{children}</P.Popover.Content>;
};
Popover.Arrow = (p: PropsOf<typeof P.Popover.Arrow>): Child => <P.Popover.Arrow {...p} class={[part('arrow'), p.class]} />;
Popover.Close = (p: PropsOf<typeof P.Popover.Close>): Child => <P.Popover.Close {...p} class={[buttonClass('secondary'), p.class]} />;

export interface MenuProps extends P.MenuProps {}
export function Menu(p: MenuProps): Child { return P.Menu(p); }
Menu.Trigger = (p: PropsOf<typeof P.Menu.Trigger>): Child => {
  const children = [p.children, <Icon name="chevron-down" class={part('down')} />];
  return <P.Menu.Trigger {...p} class={[part('trigger'), p.class]}>{children}</P.Menu.Trigger>;
};
Menu.Content = (p: PropsOf<typeof P.Menu.Content>): Child => <P.Menu.Content {...p} class={[part('popup'), p.class]} />;
Menu.Item = (p: PropsOf<typeof P.Menu.Item>): Child => <P.Menu.Item {...p} class={[part('item'), p.class]} />;
Menu.Label = (p: PropsOf<typeof P.Menu.Label>): Child => <P.Menu.Label {...p} class={[part('hint'), p.class]} />;
Menu.Separator = (p: PropsOf<typeof P.Menu.Separator>): Child => <P.Menu.Separator {...p} class={[part('separator'), p.class]} />;
Menu.RadioGroup = P.Menu.RadioGroup;
Menu.RadioItem = (p: PropsOf<typeof P.Menu.RadioItem>): Child => <P.Menu.RadioItem {...p} class={[part('item'), part('choice'), p.class]} />;
Menu.CheckboxItem = (p: PropsOf<typeof P.Menu.CheckboxItem>): Child => <P.Menu.CheckboxItem {...p} class={[part('item'), part('choice'), p.class]} />;
/** The tick of a checkbox or radio item, at its end. */
Menu.ItemIndicator = (p: PropsOf<typeof P.Menu.ItemIndicator>): Child => <P.Menu.ItemIndicator {...p} class={[part('mark'), p.class]}>{p.children ?? <Icon name="check" class={part('icon')} />}</P.Menu.ItemIndicator>;
Menu.Sub = P.Menu.Sub;
Menu.SubTrigger = (p: PropsOf<typeof P.Menu.SubTrigger>): Child => {
  const children = [p.children, <Icon name="chevron-right" class={part('right')} />];
  return <P.Menu.SubTrigger {...p} class={[part('item'), p.class]}>{children}</P.Menu.SubTrigger>;
};
Menu.SubContent = (p: PropsOf<typeof P.Menu.SubContent>): Child => <P.Menu.SubContent {...p} class={[part('popup'), p.class]} />;

export interface ContextMenuProps extends P.MenuProps {}
export function ContextMenu(p: ContextMenuProps): Child { return P.ContextMenu(p); }
ContextMenu.Trigger = (p: PropsOf<typeof P.ContextMenu.Trigger>): Child => <P.ContextMenu.Trigger {...p} class={[part('trigger'), p.class]} />;
ContextMenu.Content = Menu.Content;
ContextMenu.Item = Menu.Item;
ContextMenu.Separator = Menu.Separator;
ContextMenu.Sub = Menu.Sub;
ContextMenu.SubTrigger = Menu.SubTrigger;
ContextMenu.SubContent = Menu.SubContent;

export interface HoverCardProps extends ViewProps, Omit<P.AnchorOptions, 'fit'> { content: Child; contentClass?: ClassValue }
export function HoverCard(p: HoverCardProps): Child {
  const card = (): Child => { const content = p.content; return <View class={[part('popup'), p.contentClass]}>{content}</View>; };
  return <P.HoverCard {...p} class={[part('trigger'), p.class]} content={card()} />;
}
export interface TooltipProps extends ButtonProps, Omit<P.AnchorOptions, 'fit'> { delay?: number; content: Child; contentClass?: ClassValue }
export function Tooltip(p: TooltipProps): Child {
  const tip = P.tooltip(() => p.content, {
    placement: p.placement, offset: p.offset ?? 8, padding: p.padding, flip: p.flip, shift: p.shift,
    delay: p.delay ?? 700, get class() { return [part('tip'), p.contentClass]; },
  });
  const use = attachments(tip, p.use);
  return <Button {...p} use={use} class={[buttonClass('secondary'), p.class]} />;
}
export interface ToasterProps extends P.ToasterProps {}
export function Toaster(p: ToasterProps): Child {
  const slots = () => toastVariants({ position: p.position ?? 'bottom-right', classes: p.classes ?? {}, class: p.class }, overridesOf('Toast'));
  return <P.Toaster {...p} closeContent={p.closeContent ?? <Icon name="x" class={part('icon')} />} class={slots().root} classes={slots()} />;
}
export { toast, toasts } from '@lapisui/primitives';
export type { ToastOptions, ToastHandle, ToastPosition } from '@lapisui/primitives';

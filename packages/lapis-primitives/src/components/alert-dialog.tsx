import { Dialog, type DialogContentProps } from './dialog.js';
import type { Child, Event } from '@lapisui/core';
export function AlertDialog(p: Parameters<typeof Dialog>[0]): Child {
  return Dialog({ get open() { return p.open; }, defaultOpen: p.defaultOpen, onOpenChange: p.onOpenChange,
    modal: true, get children() { return p.children; } });
}
AlertDialog.Trigger = Dialog.Trigger;
AlertDialog.Portal = Dialog.Portal;
AlertDialog.Backdrop = Dialog.Backdrop;
AlertDialog.Popup = (p: DialogContentProps): Child => {
  // the user's callback hears the press; the dialog stays either way
  const prevent = (event: Event): void => { p.onPointerDownOutside?.(event); event.preventDefault(); };
  return <Dialog.Popup role="alertdialog" {...p} onPointerDownOutside={prevent} />;
};
AlertDialog.Title = Dialog.Title;
AlertDialog.Description = Dialog.Description;
AlertDialog.Cancel = Dialog.Close;
AlertDialog.Action = Dialog.Close;

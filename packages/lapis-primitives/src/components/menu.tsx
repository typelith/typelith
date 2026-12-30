/**
 * Menu: a trigger and a list of items in an anchored, non-modal layer. Arrow keys move between items (rovingFocus),
 * typing jumps to an item (typeahead), Enter / Space / click select it, Escape or an outside press close, focus returns to the
 * trigger. Sub menus open to the side (ArrowRight / Enter / click / hover) and close with ArrowLeft / Escape.
 */
import { contextMenu, createContext, Show, Portal, View, type A11yOptions, type AriaRole, type Child, type TextProps as BaseTextProps, type ViewProps as BaseViewProps, type Element, type Event, type KeyboardEvent, type PointerEvent, type Attachment } from '@lapisui/core';
import { type ButtonProps as BaseButtonProps } from './button.js';
import { defer, signal } from '@lapisui/core/signals';
import { PopupList, PopupState, textOf } from './popup.js';
import { Controllable, partUse, renderPart, flag, later, openState } from './shared.js';
import { anchored, fitted } from './anchored.js';
import { dismiss, returnFocus } from './behaviors.js';
import type { AnchorOptions } from './behaviors.js';
import { closer, labelled, track } from './dialog.js';
import { safePolygon } from '../primitives/hover.js';

export interface MenuProps { open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; children?: Child }
export interface MenuContentProps extends ViewProps, AnchorOptions {
  onEscapeKeyDown?: (event: Event) => void;
  onPointerDownOutside?: (event: Event) => void;
}
/** Passed to onSelect; preventDefault() keeps the menu open. */
export interface MenuSelectEvent { readonly defaultPrevented: boolean; preventDefault(): void }
export interface MenuItemProps extends ViewProps {
  disabled?: boolean;
  /** Label for typeahead (default: the strings among the children). */
  textValue?: string;
  onSelect?: (event: MenuSelectEvent) => void;
}
/** Uncontrolled `defaultChecked` / `defaultValue` apply each time the content mounts (every opening); pass `checked` / `value` to keep a choice. */
export interface MenuCheckboxItemProps extends MenuItemProps { checked?: boolean; defaultChecked?: boolean; onCheckedChange?: (checked: boolean) => void }
export interface MenuRadioGroupProps extends ViewProps { value?: string; defaultValue?: string; onValueChange?: (value: string) => void }
export interface MenuRadioItemProps extends MenuItemProps { value: string }
export interface MenuSubProps { open?: boolean; defaultOpen?: boolean; onOpenChange?: (open: boolean) => void; children?: Child }

type Focus = 'first' | 'last' | 'content' | 'none';
/** One open level (the root menu or a sub menu): its items and how to close it. */
class Level extends PopupList {
  constructor(readonly close: () => void) { super(true); }
  focus(which: Focus, content: Element): void {
    if (which === 'none') return;
    const items = this.roving.items();
    const item = which === 'first' ? items[0] : which === 'last' ? items[items.length - 1] : undefined;
    (item ?? content).focus();
  }
}
/** Open state of the menu or of a sub menu, and where focus goes when it opens. */
class OpenState extends PopupState<MenuProps, Focus> {
  readonly popup = signal<Element | undefined>(undefined);
  level: Level | undefined;
  constructor(props: MenuProps) { super(props, 'menu', 'content'); }
  override show(focus: Focus): void {
    const wasOpen = this.open.peek();
    super.show(focus);
    if (wasOpen && focus !== 'none') {
      const content = this.popup.peek();
      if (this.level !== undefined && content !== undefined) this.level.focus(focus, content);
    }
  }
}
const MenuContext = createContext<OpenState | undefined>(undefined);
const SubContext = createContext<OpenState | undefined>(undefined);
const LevelContext = createContext<Level | undefined>(undefined);
const RadioContext = createContext<Controllable<string | undefined> | undefined>(undefined);
const IndicatorContext = createContext<(() => boolean) | undefined>(undefined);
function need<T>(value: T | undefined, part: string, parent: string): T {
  if (value === undefined) throw new Error(part + ' must be inside ' + parent);
  return value;
}

export function Menu(p: MenuProps): Child {
  return later(() => MenuContext.Provider({ value: new OpenState(p), get children() { return p.children; } }));
}
function Trigger(p: ButtonProps): Child {
  return later(() => {
    const s = need(MenuContext.value, 'Menu.Trigger', '<Menu>');
    const use = [track(s.trigger), labelled(s.label, p.id ?? s.triggerId)];
    const click = (): void => { if (s.open.peek()) s.open.set(false); else s.show('content'); };
    const keyDown = (event: Event): void => {
      const key = (event as KeyboardEvent).key;
      if (key === 'ArrowDown' || key === 'Enter' || key === ' ') { event.preventDefault(); s.show('first'); }
      else if (key === 'ArrowUp') { event.preventDefault(); s.show('last'); }
    };
    const controls = (): string | undefined => s.open.value ? s.controls.value : undefined, dataState = (): string => openState(s.open.value);
    const state = { hasPopup: 'menu' as const, get expanded() { return s.open.value; }, get controls() { return controls(); } };
    return renderPart('button', p, {
      id: () => p.id ?? s.triggerId, state, attrs: [['data-state', dataState]],
      use, on: { onClick: click, onKeyDown: keyDown },
    });
  });
}
/** The list of one level: role="menu" in an automatic Portal layer, anchored to its trigger. */
function list(p: MenuContentProps, s: OpenState, placementDefault: 'bottom-start' | 'right-start', onKey: (event: Event, level: Level) => void): Child {
  return Show({ get when() { return s.open.value; }, children: () => later(() => {
    const element = signal<Element | undefined>(undefined), level = new Level(() => s.open.set(false));
    s.level = level;
    defer(() => { if (s.level === level) s.level = undefined; });
    const place = anchored(() => s.trigger.value, p, placementDefault);
    returnFocus(() => element.peek());
    const dataState = (): string => openState(s.open.value), keyDown = (event: Event): void => onKey(event, level);
    // the trigger names the menu by default (a user's own name, in its use, replaces it)
    const base = { role: 'menu' as const, tabIndex: -1, get labelledBy() { return s.label.value; } }, state = { orientation: 'vertical' as const };
    const use = [track(element), track(s.popup), labelled(s.controls, p.id ?? s.contentId), place.use, dismiss(closer(level.close, p), { inside: () => [s.trigger.peek()] }), level.roving,
      level.search(), (content: Element): void => level.focus(s.focus, content)];
    return Portal({ children: LevelContext.Provider({ value: level, children: renderPart('view', p, {
      base, state, id: () => p.id ?? s.contentId,
      attrs: [['data-state', dataState], ...place.attrs],
      use, on: { onKeyDown: keyDown }, ...fitted(p),
    }) }) });
  }) });
}
function Content(p: MenuContentProps): Child {
  return later(() => list(p, need(MenuContext.value, 'Menu.Content', '<Menu>'), 'bottom-start', (event, level) => {
    // Tab leaves the menu: close it (focus goes back to the trigger).
    if ((event as KeyboardEvent).key === 'Tab') { event.preventDefault(); level.close(); }
  }));
}
interface ItemBehaviour {
  role: AriaRole;
  id?: () => string | undefined;
  /** aria-checked and data-state of a checkbox / radio item. */
  checked?: () => boolean;
  /** The sub menu a SubTrigger opens (aria-haspopup / aria-expanded / aria-controls / data-state). */
  sub?: OpenState;
  /** What selecting does besides onSelect; returns false to keep the menu open. */
  activate: () => boolean;
  key?: (event: KeyboardEvent) => boolean;
  hover?: () => void;
  use?: readonly Attachment<Element>[];
}
/** Item behaviour: focusable by keys and hover, data-highlighted while focused, selected by click / Enter / Space. */
function item(p: MenuItemProps, b: ItemBehaviour): Child {
  return later(() => {
    const level = need(LevelContext.value, 'Menu items', '<Menu.Content> or <Menu.SubContent>'), root = need(MenuContext.value, 'Menu items', '<Menu>');
    const highlighted = signal(false);
    const select = (): void => {
      if (p.disabled) return;
      let prevented = false;
      p.onSelect?.({ get defaultPrevented() { return prevented; }, preventDefault() { prevented = true; } });
      if (b.activate() && !prevented) root.open.set(false);
    };
    const use = [level.roving.item, level.register(() => p.textValue ?? textOf(p.children), () => !!p.disabled), ...b.use ?? []];
    const keyDown = (event: Event): void => {
      const key = event as KeyboardEvent;
      if (b.key?.(key) || (key.key === ' ' && level.typing())) return;
      if (key.key === 'Enter' || key.key === ' ') { event.preventDefault(); select(); }
    };
    const enter = (event: PointerEvent<Element>): void => {
      if (p.disabled || event.pointerType === 'touch') return;
      event.currentTarget.focus();
      b.hover?.();
    };
    const focus = (): void => { highlighted.value = true; }, blur = (): void => { highlighted.value = false; };
    const checked = b.checked, sub = b.sub;
    const dataState = (): string | undefined => checked !== undefined ? (checked() ? 'checked' : 'unchecked') : sub !== undefined ? openState(sub.open.value) : undefined;
    const controls = (): string | undefined => sub !== undefined && sub.open.value ? sub.controls.value : undefined;
    // menu items stay in the arrow-key order when disabled (aria-disabled, WAI-ARIA APG)
    const base = { role: b.role, tabIndex: -1 };
    const disabled = (): 'focusable' | undefined => p.disabled ? 'focusable' : undefined;
    const state: A11yOptions = checked !== undefined ? { get disabled() { return disabled(); }, get checked() { return checked(); } }
      : sub !== undefined ? { get disabled() { return disabled(); }, hasPopup: 'menu', get expanded() { return sub.open.value; }, get controls() { return controls(); } }
      : { get disabled() { return disabled(); } };
    const attrs: [string, () => string | number | boolean | undefined][] = [['data-disabled', () => flag(p.disabled)], ['data-highlighted', () => flag(highlighted.value)]];
    if (checked !== undefined || sub !== undefined) attrs.push(['data-state', dataState]);
    return renderPart('view', p, { base, state, id: b.id ?? (() => p.id), attrs, use,
      on: { onClick: select, onKeyDown: keyDown, onPointerEnter: enter, onFocus: focus, onBlur: blur } });
  });
}
function Item(p: MenuItemProps): Child { return item(p, { role: 'menuitem', activate: () => true }); }
function CheckboxItem(p: MenuCheckboxItemProps): Child {
  return later(() => {
    const checked = new Controllable(() => p.checked, p.defaultChecked ?? false, () => p.onCheckedChange);
    return IndicatorContext.Provider({ value: () => checked.value, children: item(p, {
      role: 'menuitemcheckbox', checked: () => checked.value,
      activate: () => { checked.set(!checked.peek()); return true; },
    }) });
  });
}
function RadioGroup(p: MenuRadioGroupProps): Child {
  return later(() => {
    const value = new Controllable<string | undefined>(() => p.value, p.defaultValue, () => p.onValueChange as ((value: string | undefined) => void) | undefined);
    return RadioContext.Provider({ value, children: renderPart('view', p, { base: { role: 'group' } }) });
  });
}
function RadioItem(p: MenuRadioItemProps): Child {
  return later(() => {
    const group = need(RadioContext.value, 'Menu.RadioItem', '<Menu.RadioGroup>'), checked = (): boolean => group.value === p.value;
    return IndicatorContext.Provider({ value: checked, children: item(p, {
      role: 'menuitemradio', checked,
      activate: () => { group.set(p.value); return true; },
    }) });
  });
}
/** Shown while its checkbox / radio item is checked. */
function ItemIndicator(p: ViewProps): Child {
  return later(() => {
    const checked = need(IndicatorContext.value, 'Menu.ItemIndicator', 'a checkbox or radio item');
    return Show({ get when() { return checked(); }, children: () => renderPart('view', p, { attrs: [['data-state', () => 'checked']] }) });
  });
}
function Separator(p: ViewProps): Child {
  const base = { role: 'separator' as const }, state = { orientation: 'horizontal' as const };
  return renderPart('view', p, { base, state });
}
function Label(p: TextProps): Child { return renderPart('text', p, {}); }
function Sub(p: MenuSubProps): Child {
  return later(() => SubContext.Provider({ value: new OpenState(p), get children() { return p.children; } }));
}
/** Keep the corridor to the presented edge, including after anchor flip or shift (the safe triangle of hover()). */
function subCorridor(sub: OpenState): Attachment<Element> { return safePolygon(() => sub.popup.peek(), () => sub.open.set(false)); }
/** An item that opens its sub menu (click, Enter, Space, ArrowRight: focus on its first item; hover: open only). */
function SubTrigger(p: MenuItemProps): Child {
  return later(() => {
    const sub = need(SubContext.value, 'Menu.SubTrigger', '<Menu.Sub>');
    return item(p, {
      role: 'menuitem', id: () => p.id ?? sub.triggerId, sub,
      activate: () => { sub.show('first'); return false; },
      key: event => { if (event.key !== 'ArrowRight' || p.disabled) return false; event.preventDefault(); sub.show('first'); return true; },
      hover: () => { if (!sub.open.peek()) sub.show('none'); },
      use: [track(sub.trigger), subCorridor(sub), labelled(sub.label, p.id ?? sub.triggerId)],
    });
  });
}
function SubContent(p: MenuContentProps): Child {
  return later(() => {
    need(LevelContext.value, 'Menu.SubContent', '<Menu.Content>');
    const sub = need(SubContext.value, 'Menu.SubContent', '<Menu.Sub>'), root = need(MenuContext.value, 'Menu.SubContent', '<Menu>');
    return list(p, sub, 'right-start', (event, level) => {
      const key = (event as KeyboardEvent).key;
      // a sub menu is a layer of its own: Tab out of it closes the whole menu
      if (key === 'Tab') { event.preventDefault(); root.open.set(false); }
      else if (key === 'ArrowLeft') { event.preventDefault(); level.close(); }
    });
  });
}
/** A point or element the content anchors to, with no trigger behaviour (popupMenu()'s virtual point). */
function Anchor(p: ViewProps): Child {
  return later(() => {
    const s = need(MenuContext.value, 'Menu.Anchor', '<Menu>');
    return <View {...p} use={partUse(undefined, [track(s.trigger)], p.use, undefined)} />;
  });
}
Menu.Trigger = Trigger;
Menu.Anchor = Anchor;
Menu.Content = Content;
Menu.Item = Item;
Menu.Separator = Separator;
Menu.Label = Label;
Menu.CheckboxItem = CheckboxItem;
Menu.RadioGroup = RadioGroup;
Menu.RadioItem = RadioItem;
Menu.ItemIndicator = ItemIndicator;
Menu.Sub = Sub;
Menu.SubTrigger = SubTrigger;
Menu.SubContent = SubContent;
type ButtonProps = BaseButtonProps & import('./shared.js').Delegation;
type ViewProps = BaseViewProps & import('./shared.js').Delegation;
type TextProps = BaseTextProps & import('./shared.js').Delegation;

export function ContextMenu(p: MenuProps): Child { return Menu(p); }
const ContextTrigger = (p: ViewProps): Child => later(() => {
  const s = need(MenuContext.value, 'ContextMenu.Trigger', '<ContextMenu>');
  // The secondary button, a touch long press, the ContextMenu key / Shift+F10 and the screen reader's action
  const use = [track(s.trigger), labelled(s.label, p.id ?? s.triggerId), contextMenu({ onOpen: () => s.show('first') })];
  const base = { tabIndex: 0 }, state = { hasPopup: 'menu' as const, get expanded() { return s.open.value; } };
  return renderPart('view', p, { base, state, use, id: () => p.id ?? s.triggerId });
});
ContextMenu.Trigger = ContextTrigger;
ContextMenu.Content = Content;
ContextMenu.Item = Item;
ContextMenu.Separator = Separator;
ContextMenu.Sub = Sub;
ContextMenu.SubTrigger = SubTrigger;
ContextMenu.SubContent = SubContent;

/**
 * Commands and menu items (the part popupMenu() needs): one description of an action that menus, toolbars and
 * shortcuts share. `enabled` as a string means disabled, with the reason. `resolveMenu` turns a menu into the host's native menu items
 * (LH-1 `NativeMenuItem`: only ids cross to the host) and the lookup from an id back to its command.
 */
import type { NativeMenuItem } from '@lapisui/core';

export interface Command {
  readonly kind?: 'command';
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly shortcut?: string;
  readonly tone?: 'default' | 'destructive';
  /** false or a reason (shown to the user): disabled. */
  readonly enabled?: boolean | string;
  readonly hidden?: boolean;
  readonly checked?: boolean;
  readonly keywords?: readonly string[];
  readonly group?: string;
  readonly description?: string;
  run(): void;
}
export interface MenuSeparator { readonly kind: 'separator' }
export interface MenuSubmenu { readonly kind: 'submenu'; readonly label: string; readonly icon?: string; readonly items: readonly MenuItem[] }
export type MenuItem = Command | MenuSeparator | MenuSubmenu;

export function isCommandEnabled(command: Command): boolean { return command.enabled === undefined || command.enabled === true; }
export function commandDisabledReason(command: Command): string | undefined { return typeof command.enabled === 'string' ? command.enabled : undefined; }

/** Hidden commands dropped, separators only between items, sub menus one level deep (a deeper one is inlined). */
export function resolveMenu(items: readonly MenuItem[]): { native: NativeMenuItem[]; lookup: Map<string, Command> } {
  const lookup = new Map<string, Command>();
  const level = (list: readonly MenuItem[], depth: number): NativeMenuItem[] => {
    const out: NativeMenuItem[] = [];
    let gap = false;
    const push = (item: NativeMenuItem): void => { if (gap && out.length > 0) out.push({ kind: 'separator' }); gap = false; out.push(item); };
    for (const item of list) {
      if (item.kind === 'separator') { gap = true; continue; }
      if (item.kind === 'submenu') {
        const inner = level(item.items, depth + 1);
        if (inner.length === 0) continue;
        if (depth > 0) { for (const each of inner) push(each); continue; }
        const sub: { kind: 'submenu'; title: string; icon?: string; items: readonly NativeMenuItem[] } = { kind: 'submenu', title: item.label, items: inner };
        if (item.icon !== undefined) sub.icon = item.icon;
        push(sub);
        continue;
      }
      const command = item as Command;
      if (command.hidden === true) continue;
      lookup.set(command.id, command);
      push(nativeItem(command));
    }
    return out;
  };
  return { native: level(items, 0), lookup };
}
function nativeItem(c: Command): NativeMenuItem {
  const item: { kind: 'item'; id: string; title: string; icon?: string; shortcut?: string; enabled?: boolean; checked?: boolean; tone?: 'default' | 'destructive' } =
    { kind: 'item', id: c.id, title: c.label, enabled: isCommandEnabled(c) };
  if (c.icon !== undefined) item.icon = c.icon;
  if (c.shortcut !== undefined) item.shortcut = c.shortcut;
  if (c.checked !== undefined) item.checked = c.checked;
  if (c.tone !== undefined) item.tone = c.tone;
  return item;
}

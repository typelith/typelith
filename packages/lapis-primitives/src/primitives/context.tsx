/**
 * `popupMenu(items, at)`: a context menu at a window point. Where the host has a native menu (LH-1
 * `MountHost.popupMenu`) the OS draws it; if absent or refused, the same items are drawn as a `Menu` anchored to the point —
 * arrow keys, typeahead, one level of sub menus with the safe triangle, Escape closes and focus returns. Resolves to whether a command
 * ran. Open it from the core `contextMenu()` attachment: `use={[contextMenu({ onOpen: at => popupMenu(items(), at) })]}`.
 */
import { portal, Show, Text, type Child, type NativeMenuItem } from '@lapisui/core';
import { boundToWindow, interaction, inWindow } from '@lapisui/core/bridge';
import { defer } from '@lapisui/core/signals';
import { Menu } from '../components/menu.js';
import { resolveMenu, type Command, type MenuItem } from './command.js';

export function popupMenu(items: readonly MenuItem[], at: { readonly x: number; readonly y: number }): Promise<boolean> {
  return inWindow(() => openMenu(items, at)) ?? Promise.resolve(false);
}
function openMenu(items: readonly MenuItem[], at: { readonly x: number; readonly y: number }): Promise<boolean> {
  const { native, lookup } = resolveMenu(items);
  if (native.length === 0) return Promise.resolve(false);
  const run = (id: string | null): boolean => {
    const command = id === null ? undefined : lookup.get(id);
    if (command === undefined) return false;
    command.run();
    return true;
  };
  const result = interaction().popupMenu?.(native, at);
  if (result !== undefined) return result.then(boundToWindow(run)).then(ran => ran ?? false);
  return new Promise<boolean>((resolve, reject) => {
    let settled = false;
    const finish = (id: string | null): void => {
      if (settled) return;
      settled = true;
      void handle[Symbol.asyncDispose]();
      try { resolve(run(id)); } catch (error) { reject(error as Error); }
    };
    const entries = (list: readonly NativeMenuItem[]): Child[] => list.map((item): Child => {
      if (item.kind === 'separator') return <Menu.Separator />;
      if (item.kind === 'submenu') return <Menu.Sub><Menu.SubTrigger>{item.title}</Menu.SubTrigger><Menu.SubContent>{entries(item.items)}</Menu.SubContent></Menu.Sub>;
      const id = item.id, disabled = item.enabled === false;
      const select = (): void => finish(id);
      if (item.checked !== undefined) return <Menu.CheckboxItem checked={item.checked} disabled={disabled} data-tone={item.tone} onSelect={select}>{item.title}</Menu.CheckboxItem>;
      // the icon's name is for the app's styles (an <Icon> cannot take a name known only at run time)
      return <Menu.Item disabled={disabled} textValue={item.title} data-tone={item.tone} data-icon={item.icon} onSelect={select}>
        {item.title}<Show when={item.shortcut !== undefined}><Text data-shortcut="">{item.shortcut}</Text></Show>
      </Menu.Item>;
    });
    const handle = portal(() => {
      // closed by what it belongs to: the component that asked, or the window
      defer(() => { if (!settled) { settled = true; resolve(false); } });
      return <Menu open onOpenChange={open => { if (!open) finish(null); }}>
        <Menu.Anchor style={{ position: 'fixed', left: at.x, top: at.y, width: 0, height: 0 }} />
        <Menu.Content>{entries(native)}</Menu.Content>
      </Menu>;
    });
  });
}
export type { Command, MenuItem };

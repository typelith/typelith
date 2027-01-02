// The dbusmenu model of a tray's menu (com.canonical.dbusmenu): TrayMenuItem[] → flat items under the root 0, and the
// answers of the interface's methods (GetLayout, GetGroupProperties, GetProperty, Event, EventGroup, AboutToShow*).
import { dbus } from "lith:ffi";
import type { TrayMenuItem } from "../contract.d.ts";

const INVALID_ARGS = "org.freedesktop.DBus.Error.InvalidArgs";

export interface MenuEntry {
  readonly id: number;
  /** The program's id of the TrayMenuItem. */
  readonly key: string;
  readonly props: ReadonlyMap<string, dbus.Variant>;
  readonly enabled: boolean;
}

/** A dbusmenu label: a `_` marks a mnemonic, so a literal one is doubled. */
const label = (title: string): string => title.split("_").join("__");

export function entriesOf(menu: readonly TrayMenuItem[], idOf: (key: string) => number): MenuEntry[] {
  return menu.map(item => {
    const enabled = item.enabled ?? true;
    const props = new Map<string, dbus.Variant>([
      ["label", dbus.variant("s", label(item.title))],
      ["enabled", dbus.variant("b", enabled)],
      ["visible", dbus.variant("b", true)],
    ]);
    if (item.checked !== undefined) {
      props.set("toggle-type", dbus.variant("s", "checkmark"));
      props.set("toggle-state", dbus.variant("i", item.checked ? 1 : 0));
    }
    return { id: idOf(item.id), key: item.id, props, enabled };
  });
}

const ROOT: ReadonlyMap<string, dbus.Variant> = new Map([
  ["children-display", dbus.variant("s", "submenu")],
]);

function select(props: ReadonlyMap<string, dbus.Variant>, names: readonly string[]): ReadonlyMap<string, dbus.Variant> {
  if (names.length === 0) return props;
  const out = new Map<string, dbus.Variant>();
  for (const name of names) {
    const value = props.get(name);
    if (value !== undefined) out.set(name, value);
  }
  return out;
}

export class MenuModel {
  entries: readonly MenuEntry[] = [];
  /** Called for a "clicked" Event of an enabled item. */
  readonly onClick: (key: string) => void;
  /** Grows with every set(): hosts read the layout again when it does. */
  revision = 0;
  // An item keeps its number across set(), and a number is never given to another item: a host may still act on the menu it read before.
  ids = new Map<string, number>();
  private last = 0;
  constructor(onClick: (key: string) => void) {
    this.onClick = onClick;
  }

  set(menu: readonly TrayMenuItem[]): void {
    const ids = new Map<string, number>();
    this.entries = entriesOf(menu, key => {
      const id = ids.has(key) ? ++this.last : this.ids.get(key) ?? ++this.last; // two items may share an id
      ids.set(key, id);
      return id;
    });
    this.ids = ids;
    this.revision++;
  }

  /** Goes back to `entries`, as a new revision: hosts may have read the one in between. */
  restore(entries: readonly MenuEntry[], ids: Map<string, number>): void {
    this.entries = entries;
    this.ids = ids;
    this.revision++;
  }

  private find(id: number): MenuEntry | undefined {
    return this.entries.find(e => e.id === id);
  }

  getLayout(parent: number, depth: number, names: readonly string[]): [number, [number, ReadonlyMap<string, dbus.Variant>, dbus.Variant[]]] {
    if (parent === 0) {
      const shown = depth === 0 ? [] : this.entries;
      const children = shown.map(e => dbus.variant("(ia{sv}av)", [e.id, select(e.props, names), []]));
      return [this.revision, [0, select(ROOT, names), children]];
    }
    const e = this.find(parent);
    if (e === undefined) throw new dbus.DBusError(INVALID_ARGS, `no menu item ${parent}`);
    return [this.revision, [parent, select(e.props, names), []]];
  }

  getGroupProperties(ids: readonly number[], names: readonly string[]): [number, ReadonlyMap<string, dbus.Variant>][] {
    const wanted = ids.length === 0 ? [0, ...this.entries.map(e => e.id)] : ids;
    const rows: [number, ReadonlyMap<string, dbus.Variant>][] = [];
    for (const id of wanted) {
      const props = id === 0 ? ROOT : this.find(id)?.props;
      if (props !== undefined) rows.push([id, select(props, names)]);
    }
    return rows;
  }

  getProperty(id: number, name: string): dbus.Variant {
    const prop = (id === 0 ? ROOT : this.find(id)?.props)?.get(name);
    if (prop === undefined) throw new dbus.DBusError(INVALID_ARGS, `item ${id} has no property ${name}`);
    return prop;
  }

  event(id: number, kind: string): void {
    if (!this.dispatch(id, kind)) throw new dbus.DBusError(INVALID_ARGS, `no menu item ${id}`);
  }

  eventGroup(events: readonly [number, string, dbus.Variant, number][]): number[] {
    const unknown: number[] = [];
    for (const [id, kind] of events) {
      if (!this.dispatch(id, kind)) unknown.push(id);
    }
    return unknown;
  }

  aboutToShow(id: number): boolean {
    if (id !== 0 && this.find(id) === undefined) throw new dbus.DBusError(INVALID_ARGS, `no menu item ${id}`);
    return false;
  }

  aboutToShowGroup(ids: readonly number[]): [number[], number[]] {
    return [[], ids.filter(id => id !== 0 && this.find(id) === undefined)];
  }

  /** An Event: only "clicked" does something; false when the item does not exist. */
  private dispatch(id: number, kind: string): boolean {
    const e = this.find(id);
    if (e === undefined) return id === 0;
    if (kind === "clicked" && e.enabled) this.onClick(e.key);
    return true;
  }
}

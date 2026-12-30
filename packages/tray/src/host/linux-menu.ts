// The dbusmenu model of a tray's menu (com.canonical.dbusmenu): TrayMenuItem[] → flat items under the root 0, and the
// answers of the interface's methods (GetLayout, GetGroupProperties, GetProperty, Event, EventGroup, AboutToShow*).
import { DBusError, Out, type ExportedCall } from "@typelith/bindgen-dbus";
import type { TrayMenuItem } from "../contract.d.ts";
import { flag, int32, skipValue, text, writeLeaf, writeProps, type MenuProp } from "./linux-wire.js";

const INVALID_ARGS = "org.freedesktop.DBus.Error.InvalidArgs";

export interface MenuEntry {
  readonly id: number;
  /** The program's id of the TrayMenuItem. */
  readonly key: string;
  readonly props: readonly MenuProp[];
  readonly enabled: boolean;
}

/** A dbusmenu label: a `_` marks a mnemonic, so a literal one is doubled. */
const label = (title: string): string => title.split("_").join("__");

export function entriesOf(menu: readonly TrayMenuItem[], idOf: (key: string) => number): MenuEntry[] {
  return menu.map(item => {
    const enabled = item.enabled ?? true;
    const props: MenuProp[] = [{ name: "label", write: text(label(item.title)) }, { name: "enabled", write: flag(enabled) }, { name: "visible", write: flag(true) }];
    if (item.checked !== undefined) props.push({ name: "toggle-type", write: text("checkmark") }, { name: "toggle-state", write: int32(item.checked ? 1 : 0) });
    return { id: idOf(item.id), key: item.id, props, enabled };
  });
}

const ROOT: readonly MenuProp[] = [{ name: "children-display", write: text("submenu") }];

function select(props: readonly MenuProp[], names: readonly string[]): readonly MenuProp[] {
  return names.length === 0 ? props : props.filter(p => names.includes(p.name));
}

function strings(c: ExportedCall): string[] {
  const out: string[] = [];
  for (let n = c.args.count(8); n > 0; n--) out.push(c.args.str());
  return out;
}

function ints(c: ExportedCall): number[] {
  const out: number[] = [];
  for (let n = c.args.count(4); n > 0; n--) out.push(c.args.i32());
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

  /** The reply of a call of the com.canonical.dbusmenu interface (the Bincode of its out-signature). */
  call(c: ExportedCall): Uint8Array {
    const o = new Out();
    switch (c.member) {
      case "GetLayout": {
        const parent = c.args.i32();
        const depth = c.args.i32();
        const names = strings(c);
        o.u32(this.revision);
        o.i32(parent);
        if (parent === 0) {
          writeProps(o, select(ROOT, names));
          const shown = depth === 0 ? [] : this.entries;
          o.u64(BigInt(shown.length));
          for (const e of shown) writeLeaf(o, e.id, select(e.props, names));
        } else {
          const e = this.find(parent);
          if (e === undefined) throw new DBusError(INVALID_ARGS, `no menu item ${parent}`);
          writeProps(o, select(e.props, names));
          o.u64(0n);
        }
        return o.finish();
      }
      case "GetGroupProperties": {
        const ids = ints(c);
        const names = strings(c);
        const wanted = ids.length === 0 ? [0, ...this.entries.map(e => e.id)] : ids;
        const rows = wanted.flatMap(id => id === 0 ? [{ id, props: ROOT }] : this.find(id) === undefined ? [] : [{ id, props: this.find(id)!.props }]);
        o.u64(BigInt(rows.length));
        for (const r of rows) { o.i32(r.id); writeProps(o, select(r.props, names)); }
        return o.finish();
      }
      case "GetProperty": {
        const id = c.args.i32();
        const name = c.args.str();
        const prop = (id === 0 ? ROOT : this.find(id)?.props)?.find(p => p.name === name);
        if (prop === undefined) throw new DBusError(INVALID_ARGS, `item ${id} has no property ${name}`);
        prop.write(o);
        return o.finish();
      }
      case "Event": {
        const id = c.args.i32();
        const kind = c.args.str();
        if (!this.event(id, kind)) throw new DBusError(INVALID_ARGS, `no menu item ${id}`);
        return o.finish();
      }
      case "EventGroup": {
        const unknown: number[] = [];
        for (let n = c.args.count(16); n > 0; n--) {
          const id = c.args.i32();
          const kind = c.args.str();
          skipValue(c.args);
          c.args.u32();
          if (!this.event(id, kind)) unknown.push(id);
        }
        o.u64(BigInt(unknown.length));
        for (const id of unknown) o.i32(id);
        return o.finish();
      }
      case "AboutToShow": {
        const id = c.args.i32();
        if (id !== 0 && this.find(id) === undefined) throw new DBusError(INVALID_ARGS, `no menu item ${id}`);
        o.bool(false);
        return o.finish();
      }
      case "AboutToShowGroup": {
        const unknown = ints(c).filter(id => id !== 0 && this.find(id) === undefined);
        o.u64(0n);
        o.u64(BigInt(unknown.length));
        for (const id of unknown) o.i32(id);
        return o.finish();
      }
    }
    throw new DBusError("org.freedesktop.DBus.Error.UnknownMethod", `com.canonical.dbusmenu has no ${c.member}`);
  }

  /** An Event: only "clicked" does something; false when the item does not exist. */
  private event(id: number, kind: string): boolean {
    const e = this.find(id);
    if (e === undefined) return id === 0;
    if (kind === "clicked" && e.enabled) this.onClick(e.key);
    return true;
  }
}

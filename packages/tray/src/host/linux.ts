// Linux: a StatusNotifierItem on the session bus. The program *is* the service: it owns a bus name
// `org.kde.StatusNotifierItem-<pid>-0`, exports /StatusNotifierItem (org.kde.StatusNotifierItem) and /MenuBar
// (com.canonical.dbusmenu) with `bus.export`, and registers the name with org.kde.StatusNotifierWatcher.
// The watcher / bus proxies come from ../gen/linux.gen.ts (`lith bindgen dbus` of bindgen/linux/org.kde.StatusNotifier.xml).
// The watcher (the desktop's tray host) may come later than the program, which is started with the session, or be restarted:
// the item is registered with every one that appears. No session bus is UNSUPPORTED_OS.
//
// Icon: the Source's bytes are written to a private directory and exposed as IconThemePath + IconName (hosts look an
// unthemed icon up directly in the path), instead of decoding to IconPixmap ARGB: no image decoder is needed and SVG works.
// Events: SNI has Activate (left), SecondaryActivate (middle) and ContextMenu (right) and no double click, so "double-click"
// is never produced; `bounds` is always null (a Wayland client has no global coordinates and the x / y of the calls are the
// host's, not a screen rectangle the contract can vouch for). iconAsTemplate has no Linux counterpart and is ignored.
// One tray per program: the exported paths `/StatusNotifierItem` and `/MenuBar` are fixed by the protocol.
import { dbus } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed } from "@lapisui/capability-types";
import { listen, sessionBus } from "@typelith/bindgen-dbus/bus";
import { UNKNOWN_IS_FAULT, busError, dbusErrorName, dbusServiceAbsent } from "@typelith/bindgen-dbus/errors";
import { programName, republish } from "@typelith/bindgen-dbus/service";
import * as fs from "lith:fs";
import * as process from "lith:process";
import { DBus, StatusNotifierWatcher } from "../gen/linux.gen.js";
import { type EventFeed, queuedFeed } from "@lapisui/capability-types/feed";
import { MenuModel } from "./linux-menu.js";

const BUS_NAME = "org.freedesktop.DBus";
const BUS_PATH = "/org/freedesktop/DBus";
const WATCHER = "org.kde.StatusNotifierWatcher";
const ITEM_PATH = "/StatusNotifierItem";
const MENU_PATH = "/MenuBar";
const ITEM = "org.kde.StatusNotifierItem";
const MENU = "com.canonical.dbusmenu";

let live = false;

const fail = (error: unknown): PlatformError => busError(error, UNKNOWN_IS_FAULT);

function extensionOf(mime: string): string {
  if (mime === "image/svg+xml") return "svg";
  if (mime === "image/x-xpixmap") return "xpm";
  return "png";
}

type ToolTip = readonly [string, readonly (readonly [number, number, Uint8Array])[], string, string];
type ItemExport = dbus.Exported<
  { readonly IconName: string; readonly Title: string; readonly ToolTip: ToolTip; readonly Menu: string; readonly ItemIsMenu: boolean },
  { readonly NewTitle: []; readonly NewIcon: []; readonly NewMenu: []; readonly NewToolTip: [] }
>;
type MenuExport = dbus.Exported<Record<string, never>, { readonly LayoutUpdated: [number, number] }>;

interface Published {
  readonly item: ItemExport;
  readonly menu: MenuExport;
  readonly name: dbus.BusName;
  readonly stop: AbortController;
}

class LinuxTray implements Contract.Tray {
  private readonly feeds = new Set<EventFeed<Contract.TrayEvent>>();
  private closed: Promise<void> | null = null;
  private published: Published | null = null;
  private readonly name: string;
  private readonly dir: string;
  private icon = "";
  private readonly menu = new MenuModel(key => { this.emit({ type: "menu-item", id: key }); });
  private title: string | undefined;
  private tooltip: string | undefined;
  private menuOnLeftClick = false;
  private icons: string[] = [];
  private iconCount = 0;
  private updating: Promise<void> = Promise.resolve();
  constructor(name: string, dir: string) {
    this.name = name;
    this.dir = dir;
  }

  emit(event: Contract.TrayEvent): void {
    for (const f of this.feeds) f.push(event);
  }

  async start(options: Contract.TrayOptions): Promise<void> {
    this.icon = await this.addIcon(options.icon);
    this.describe(options);
    await this.publish(false);
  }

  private restart(): void {
    void republish("tray", () => this.publish(true), () => this.closed !== null);
  }

  /** Puts the item on the bus as it is now, under its name. */
  private async publish(retry: boolean): Promise<void> {
    const bus = await sessionBus();
    const stop = new AbortController();
    let lost = false;
    let active = false;
    const hasMenu = this.menu.entries.length > 0;
    const item = bus.export(ITEM_PATH, ITEM, {
      methods: {
        Activate: { arguments: ["i", "i"], return: "", call: () => { this.emit({ type: "click", button: "left", bounds: null }); } },
        SecondaryActivate: { arguments: ["i", "i"], return: "", call: () => { this.emit({ type: "click", button: "middle", bounds: null }); } },
        ContextMenu: { arguments: ["i", "i"], return: "", call: () => { this.emit({ type: "click", button: "right", bounds: null }); } },
        Scroll: { arguments: ["i", "s"], return: "", call: () => {} },
      },
      properties: {
        Category: { type: "s", value: "ApplicationStatus" },
        Id: { type: "s", value: programName() }, // desktops remember by it whether the user hid the icon
        Title: { type: "s", value: this.title ?? "" },
        Status: { type: "s", value: "Active" },
        WindowId: { type: "u", value: 0 },
        IconThemePath: { type: "s", value: this.dir },
        Menu: { type: "o", value: hasMenu ? MENU_PATH : "/" },
        ItemIsMenu: { type: "b", value: hasMenu && this.menuOnLeftClick },
        IconName: { type: "s", value: this.icon },
        IconPixmap: { type: "a(iiay)", value: [] },
        OverlayIconName: { type: "s", value: "" },
        OverlayIconPixmap: { type: "a(iiay)", value: [] },
        AttentionIconName: { type: "s", value: "" },
        AttentionIconPixmap: { type: "a(iiay)", value: [] },
        AttentionMovieName: { type: "s", value: "" },
        ToolTip: { type: "(sa(iiay)ss)", value: ["", [], this.tooltip ?? this.title ?? "", ""] },
      },
      signals: {
        NewTitle: "",
        NewIcon: "",
        NewMenu: "",
        NewAttentionIcon: "",
        NewOverlayIcon: "",
        NewToolTip: "",
        NewStatus: "s",
      },
    });
    let menu: MenuExport | undefined;
    const dispose = () => {
      stop.abort();
      if (menu !== undefined) menu.close();
      item.close();
    };
    try {
      menu = bus.export(MENU_PATH, MENU, {
        methods: {
          GetLayout: { arguments: ["i", "i", "as"], return: "u(ia{sv}av)", call: (parent, depth, names) => this.menu.getLayout(parent, depth, names) },
          GetGroupProperties: { arguments: ["ai", "as"], return: "a(ia{sv})", call: (ids, names) => this.menu.getGroupProperties(ids, names) },
          GetProperty: { arguments: ["i", "s"], return: "v", call: (id, name) => this.menu.getProperty(id, name) },
          Event: { arguments: ["i", "s", "v", "u"], return: "", call: (id, kind) => { this.menu.event(id, kind); } },
          EventGroup: { arguments: ["a(isvu)"], return: "ai", call: events => this.menu.eventGroup(events) },
          AboutToShow: { arguments: ["i"], return: "b", call: id => this.menu.aboutToShow(id) },
          AboutToShowGroup: { arguments: ["ai"], return: "aiai", call: ids => this.menu.aboutToShowGroup(ids) },
        },
        properties: {
          Version: { type: "u", value: 3 },
          TextDirection: { type: "s", value: "ltr" },
          Status: { type: "s", value: "normal" },
          IconThemePath: { type: "as", value: [] },
        },
        signals: {
          ItemsPropertiesUpdated: "a(ia{sv})a(ias)",
          LayoutUpdated: "ui",
          ItemActivationRequested: "iu",
        },
      });
      void item.closed.then(() => {
        if (!active) { lost = true; return; }
        if (this.closed !== null || this.published === null) return;
        this.published = null;
        stop.abort();
        this.restart();
      });
      void listen(new DBus(bus, BUS_NAME, BUS_PATH).onNameOwnerChanged({ signal: stop.signal }), ([name, , owner]) => {
        if (name !== WATCHER || owner === "" || this.published === null) return;
        this.announce(bus).catch((error: unknown) => { console.error(`tray: ${String(error)}`); });
      });
      let claimed: dbus.BusName;
      try {
        claimed = await bus.requestName(this.name);
      } catch (error) {
        if (dbusErrorName(error) === "dev.typelith.Error.NameTaken") {
          throw new PlatformError("UNSUPPORTED_OPTION", "one tray per program on Linux");
        }
        throw error;
      }
      if (this.closed !== null) {
        if (!lost && !bus.closed) await claimed.release().catch(() => {});
        dispose();
        return;
      }
      if (!lost && !bus.closed) await this.announce(bus, () => !lost && !bus.closed);
      if (this.closed !== null) {
        if (!lost && !bus.closed) await claimed.release().catch(() => {});
        dispose();
        return;
      }
      // The bus can end before a successful reply reaches us.
      if (lost || bus.closed) {
        dispose();
        if (retry) throw new Error("session bus closed during tray publication");
        this.restart();
        return;
      }
      active = true;
      this.published = { item, menu, name: claimed, stop };
    } catch (error) {
      dispose();
      throw error;
    }
  }

  /** Tells the tray host of the item. Without one there is nothing to do until it appears. */
  private async announce(bus: dbus.Bus, ok = () => this.published !== null): Promise<void> {
    if (!await new DBus(bus, BUS_NAME, BUS_PATH).nameHasOwner(WATCHER) || this.closed !== null || !ok()) return;
    try {
      await new StatusNotifierWatcher(bus, WATCHER, "/StatusNotifierWatcher").registerStatusNotifierItem(this.name);
    } catch (error) {
      if (!dbusServiceAbsent(error)) throw error; // it went away in between
    }
  }

  private describe(options: Partial<Contract.TrayOptions>): void {
    this.title = options.title ?? this.title;
    this.tooltip = options.tooltip ?? this.tooltip;
    this.menuOnLeftClick = options.menuOnLeftClick ?? this.menuOnLeftClick;
    if (options.menu !== undefined) this.menu.set(options.menu);
  }

  private present(item: ItemExport): void {
    const hasMenu = this.menu.entries.length > 0;
    item.set("Title", this.title ?? "");
    item.set("ToolTip", ["", [], this.tooltip ?? this.title ?? "", ""]);
    item.set("Menu", hasMenu ? MENU_PATH : "/");
    item.set("ItemIsMenu", hasMenu && this.menuOnLeftClick);
  }

  /** Writes the icon under a new name (hosts cache an icon by its name) and returns the name; the one before the last is removed. */
  async addIcon(source: Contract.TrayOptions["icon"]): Promise<string> {
    const bytes = new Uint8Array(await new Response(await source.openStream()).arrayBuffer());
    const icon = `lapis-tray-${process.pid}-${this.iconCount++}`;
    const path = `${this.dir}/${icon}.${extensionOf(source.mimeType)}`;
    await fs.writeFile(path, bytes);
    this.icons.push(path);
    if (this.icons.length > 2) await fs.rm(this.icons.shift()!, { force: true });
    return icon;
  }

  update(options: Partial<Contract.TrayOptions>): Promise<void> {
    const done = this.updating.then(() => this.apply(options)).catch((error: unknown) => { throw fail(error); });
    this.updating = done.catch(() => undefined);
    return done;
  }

  private async apply(options: Partial<Contract.TrayOptions>): Promise<void> {
    this.open();
    const source = options.icon;
    const icon = source === undefined ? null : await this.addIcon(source);
    this.open(); // close() may have come while the icon was read
    const { icon: oldIcon, title, tooltip, menuOnLeftClick } = this;
    const { entries, ids } = this.menu;
    this.icon = icon ?? this.icon;
    this.describe(options);
    try {
      this.show(options, icon !== null, entries.length > 0);
    } catch (error) {
      // Refused, so nothing of it may show with a later update, or when the item is published again.
      this.icon = oldIcon;
      this.title = title;
      this.tooltip = tooltip;
      this.menuOnLeftClick = menuOnLeftClick;
      if (options.menu !== undefined) this.menu.restore(entries, ids);
      try { this.show(options, icon !== null, entries.length === 0); } catch { /* the bus is away: publish() will show it all */ }
      if (icon !== null) await fs.rm(this.icons.pop()!, { force: true });
      throw error;
    }
  }

  /** Puts what the item is now on the bus, and tells the hosts of what `changed` has. */
  private show(changed: Partial<Contract.TrayOptions>, iconChanged: boolean, hadMenu: boolean): void {
    const current = this.published;
    if (current === null) return;
    if (iconChanged) current.item.set("IconName", this.icon);
    this.present(current.item);
    if (iconChanged) current.item.emit("NewIcon");
    if (changed.title !== undefined) current.item.emit("NewTitle");
    if (changed.title !== undefined || changed.tooltip !== undefined) current.item.emit("NewToolTip");
    if (changed.menu !== undefined) {
      current.menu.emit("LayoutUpdated", this.menu.revision, 0);
      if (hadMenu !== this.menu.entries.length > 0) current.item.emit("NewMenu");
    }
  }

  private open(): void {
    if (this.closed !== null) throw new PlatformError("INTERNAL", "the tray is closed");
  }

  events(opts?: { signal?: AbortSignal }): Feed<Contract.TrayEvent> {
    const feed: EventFeed<Contract.TrayEvent> = queuedFeed<Contract.TrayEvent>(() => { this.feeds.delete(feed); }, { discardOnClose: true, signal: opts?.signal });
    if (this.closed !== null) feed.end(); else if (!feed.closed) this.feeds.add(feed);
    return feed;
  }

  close(): Promise<void> {
    return this.closed ??= this.shut();
  }

  private async shut(): Promise<void> {
    for (const f of this.feeds) f.end();
    this.feeds.clear();
    const current = this.published;
    this.published = null;
    try {
      if (current !== null) {
        current.stop.abort();
        current.menu.close();
        current.item.close();
        // the watcher drops the item when its name loses its owner
        await current.name.release().catch(() => {});
      }
    } finally {
      await fs.rm(this.dir, { recursive: true, force: true }).catch(() => undefined);
      live = false;
    }
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const open: typeof Contract.open = async (options) => {
  if (live) throw new PlatformError("UNSUPPORTED_OPTION", "one tray per program on Linux");
  live = true;
  let tray: LinuxTray | null = null;
  let dir = "";
  try {
    const root = process.env["XDG_RUNTIME_DIR"] ?? "/tmp";
    const name = `org.kde.StatusNotifierItem-${process.pid}-0`;
    dir = await fs.mkdtemp(`${root}/lapis-tray-`);
    tray = new LinuxTray(name, dir);
    await tray.start(options);
    return tray;
  } catch (error) {
    if (tray !== null) await tray.close().catch(() => undefined);
    else {
      if (dir !== "") await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      live = false;
    }
    throw fail(error);
  }
};

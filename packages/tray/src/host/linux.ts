// Linux: a StatusNotifierItem on the session bus. The program *is* the service: it owns a bus name
// `org.kde.StatusNotifierItem-<pid>-<n>`, exports /StatusNotifierItem (org.kde.StatusNotifierItem) and /MenuBar
// (com.canonical.dbusmenu) through @typelith/bindgen-dbus `exportObjects`, and registers the name with org.kde.StatusNotifierWatcher.
// Interface texts and the watcher / bus proxies come from ../gen/linux.* (`lith bindgen dbus --export-decls` of
// bindgen/linux/org.kde.StatusNotifier.xml). The watcher (the desktop's tray host) may come later than the
// program, which is started with the session, or be restarted: the item is registered with every one that appears. No session bus is
// UNSUPPORTED_OS.
//
// Icon: the Source's bytes are written to a private directory and exposed as IconThemePath + IconName (hosts look an
// unthemed icon up directly in the path), instead of decoding to IconPixmap ARGB: no image decoder is needed and SVG works.
// Events: SNI has Activate (left), SecondaryActivate (middle) and ContextMenu (right) and no double click, so "double-click"
// is never produced; `bounds` is always null (a Wayland client has no global coordinates and the x / y of the calls are the
// host's, not a screen rectangle the contract can vouch for). iconAsTemplate has no Linux counterpart and is ignored.
// One tray per program: the exporter is one per connection.
import type * as Contract from "../contract.d.ts";
import { PlatformError, type Feed, type PlatformErrorCode } from "@lapisui/capability-types";
import { DBusError, DBusTransport, Out, dbusServiceAbsent, platformCode, type DBusExport, type ExportHandler, type ExportedCall } from "@typelith/bindgen-dbus";
import { programName, republish } from "@typelith/bindgen-dbus/service";
import * as fs from "lith:fs";
import * as process from "lith:process";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { DBUS_EXPORT_DECLS } from "../gen/linux.dbus-export.gen.js";
import { DBus, StatusNotifierWatcher, installTransport } from "../gen/linux.gen.js";
import { type EventFeed, queuedFeed } from "@lapisui/capability-types/feed";
import { MenuModel } from "./linux-menu.js";

const BUS = { kind: "session" } as const;
const BUS_NAME = "org.freedesktop.DBus";
const BUS_PATH = "/org/freedesktop/DBus";
const WATCHER = "org.kde.StatusNotifierWatcher";
const ITEM_PATH = "/StatusNotifierItem";
const MENU_PATH = "/MenuBar";
const ITEM = "org.kde.StatusNotifierItem";
const MENU = "com.canonical.dbusmenu";
const DO_NOT_QUEUE = 4;
const PRIMARY_OWNER = 1;

const transport = new DBusTransport(DBUS_MEMBERS);
installTransport(transport);

let live = false;
let counter = 0;

function fail(error: unknown): PlatformError {
  if (error instanceof PlatformError && error.code !== "INTERNAL") return error;
  if (dbusServiceAbsent(error)) return new PlatformError("UNSUPPORTED_OS", error);
  const code = platformCode(error);
  return new PlatformError(code === null ? "INTERNAL" : code as PlatformErrorCode, error);
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    parts.push(r.value);
    size += r.value.length;
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function extensionOf(mime: string): string {
  if (mime === "image/svg+xml") return "svg";
  if (mime === "image/x-xpixmap") return "xpm";
  return "png";
}

const str = (v: string): Uint8Array => { const o = new Out(); o.str(v); return o.finish(); };
const bool = (v: boolean): Uint8Array => { const o = new Out(); o.bool(v); return o.finish(); };
const u32 = (v: number): Uint8Array => { const o = new Out(); o.u32(v); return o.finish(); };
const noPixmaps = (): Uint8Array => { const o = new Out(); o.u64(0n); return o.finish(); };
function toolTip(title: string): Uint8Array {
  const o = new Out();
  o.str("");
  o.u64(0n);
  o.str(title);
  o.str("");
  return o.finish();
}

class LinuxTray implements Contract.TrayHandle {
  private readonly feeds = new Set<EventFeed<Contract.TrayEvent>>();
  private closed: Promise<void> | null = null;
  private exporter: DBusExport | null = null;
  private readonly name: string;
  private readonly dir: string;
  private readonly bus = DBus.proxy(BUS, BUS_NAME, BUS_PATH);
  private icon = "";
  private publishing = false;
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

  /** The exported objects' handler: SNI activation calls and dbusmenu calls. */
  private handler(): ExportHandler {
    return {
      ended: (): void => {
        this.exporter = null;
        if (!this.publishing && this.closed === null) this.restart();
      },
      call: (c: ExportedCall): Uint8Array => {
        if (c.interface === MENU) return this.menu.call(c);
        if (c.interface === ITEM) {
          const button = c.member === "Activate" ? "left" : c.member === "SecondaryActivate" ? "middle" : c.member === "ContextMenu" ? "right" : null;
          if (button !== null) this.emit({ type: "click", button, bounds: null });
          else if (c.member !== "Scroll") throw new DBusError("org.freedesktop.DBus.Error.UnknownMethod", `${ITEM} has no ${c.member}`);
          return new Uint8Array(0);
        }
        throw new DBusError("org.freedesktop.DBus.Error.UnknownMethod", `${c.interface}.${c.member} is not exported`);
      },
    };
  }

  async start(options: Contract.TrayOptions): Promise<void> {
    this.icon = await this.addIcon(options.icon);
    this.describe(options);
    await this.bus.onNameOwnerChanged((name, _old, owner) => {
      if (name !== WATCHER || owner === "" || this.exporter === null) return;
      this.announce().catch((error: unknown) => { console.error(`tray: ${String(error)}`); });
    });
    await this.publish(false);
  }

  private restart(): void {
    void republish("tray", () => this.publish(true), () => this.closed !== null);
  }

  /** Puts the item on the bus as it is now, under its name. */
  private async publish(retry: boolean): Promise<void> {
    this.publishing = true;
    const exporter = transport.exportObjects(BUS, this.handler());
    try {
      this.exporter = exporter;
      this.exportAll(exporter);
      const granted = await this.bus.requestName(this.name, DO_NOT_QUEUE);
      if (granted !== PRIMARY_OWNER) throw new PlatformError("INTERNAL", `bus name ${this.name} not granted (${granted})`);
      if (this.closed !== null) return;
      if (this.exporter !== null) await this.announce();
      // The bus can end before a successful reply reaches us.
      if (this.exporter === null && this.closed === null) {
        if (retry) throw new Error("session bus closed during tray publication");
        this.restart();
      }
    } catch (error) {
      this.exporter = null;
      exporter.close();
      throw error;
    } finally {
      this.publishing = false;
    }
  }

  /** Tells the tray host of the item. Without one there is nothing to do until it appears. */
  private async announce(): Promise<void> {
    if (!await this.bus.nameHasOwner(WATCHER) || this.closed !== null || this.exporter === null) return;
    try {
      await StatusNotifierWatcher.proxy(BUS, WATCHER, "/StatusNotifierWatcher").registerStatusNotifierItem(this.name);
    } catch (error) {
      if (!dbusServiceAbsent(error)) throw error; // it went away in between
    }
  }

  /** Exports the two objects. Each property set announces PropertiesChanged; before registration nobody listens. */
  private exportAll(exporter: DBusExport): void {
    exporter.register(ITEM_PATH, DBUS_EXPORT_DECLS[ITEM]!);
    exporter.register(MENU_PATH, DBUS_EXPORT_DECLS[MENU]!);
    this.set("Category", "s", str("ApplicationStatus"));
    this.set("Id", "s", str(programName())); // desktops remember by it whether the user hid the icon
    this.set("Status", "s", str("Active"));
    this.set("WindowId", "u", u32(0));
    this.set("IconThemePath", "s", str(this.dir));
    this.set("IconName", "s", str(this.icon));
    this.set("IconPixmap", "a(iiay)", noPixmaps());
    this.set("OverlayIconName", "s", str(""));
    this.set("OverlayIconPixmap", "a(iiay)", noPixmaps());
    this.set("AttentionIconName", "s", str(""));
    this.set("AttentionIconPixmap", "a(iiay)", noPixmaps());
    this.set("AttentionMovieName", "s", str(""));
    const m = (n: string, sig: string, v: Uint8Array): void => exporter.setProperty(MENU_PATH, MENU, n, sig, v);
    m("Version", "u", u32(3));
    m("TextDirection", "s", str("ltr"));
    m("Status", "s", str("normal"));
    const none = new Out();
    none.u64(0n);
    m("IconThemePath", "as", none.finish());
    this.present();
  }

  private set(name: string, sig: string, value: Uint8Array): void {
    this.exporter?.setProperty(ITEM_PATH, ITEM, name, sig, value);
  }

  private describe(options: Partial<Contract.TrayOptions>): void {
    this.title = options.title ?? this.title;
    this.tooltip = options.tooltip ?? this.tooltip;
    this.menuOnLeftClick = options.menuOnLeftClick ?? this.menuOnLeftClick;
    if (options.menu !== undefined) this.menu.set(options.menu);
  }

  private present(): void {
    const menu = this.menu.entries.length > 0;
    this.set("Title", "s", str(this.title ?? ""));
    this.set("ToolTip", "(sa(iiay)ss)", toolTip(this.tooltip ?? this.title ?? ""));
    this.set("Menu", "o", str(menu ? MENU_PATH : "/"));
    this.set("ItemIsMenu", "b", bool(menu && this.menuOnLeftClick));
  }

  /** Writes the icon under a new name (hosts cache an icon by its name) and returns the name; the one before the last is removed. */
  async addIcon(source: Contract.TrayOptions["icon"]): Promise<string> {
    const bytes = await readAll(await source.openStream());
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
    if (iconChanged) this.set("IconName", "s", str(this.icon));
    this.present();
    const signal = (name: string): void => this.exporter?.emit(ITEM_PATH, ITEM, name, "", new Uint8Array(0));
    if (iconChanged) signal("NewIcon");
    if (changed.title !== undefined) signal("NewTitle");
    if (changed.title !== undefined || changed.tooltip !== undefined) signal("NewToolTip");
    if (changed.menu !== undefined) {
      const layout = new Out();
      layout.u32(this.menu.revision);
      layout.i32(0);
      this.exporter?.emit(MENU_PATH, MENU, "LayoutUpdated", "ui", layout.finish());
      if (hadMenu !== this.menu.entries.length > 0) signal("NewMenu");
    }
  }

  private open(): void {
    if (this.closed !== null) throw new PlatformError("INTERNAL", "the tray is closed");
  }

  setTitle(title: string): Promise<void> { return this.update({ title }); }

  events(): Feed<Contract.TrayEvent> {
    const feed: EventFeed<Contract.TrayEvent> = queuedFeed<Contract.TrayEvent>(() => { this.feeds.delete(feed); }, { discardOnClose: true });
    if (this.closed !== null) feed.end(); else this.feeds.add(feed);
    return feed;
  }

  close(): Promise<void> {
    return this.closed ??= this.shut();
  }

  private async shut(): Promise<void> {
    for (const f of this.feeds) f.end();
    this.feeds.clear();
    const e = this.exporter;
    this.exporter = null;
    try {
      if (e !== null) {
        e.unregister(MENU_PATH);
        e.unregister(ITEM_PATH);
        e.close();
      }
      // the watcher drops the item when its name loses its owner
      if (e !== null) await this.bus.releaseName(this.name).catch(() => 0);
      await transport.close();
    } finally {
      await fs.rm(this.dir, { recursive: true, force: true }).catch(() => undefined);
      live = false;
    }
  }

  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

export const createTray: typeof Contract.createTray = async (options) => {
  if (live) throw new PlatformError("UNSUPPORTED_OPTION", "one tray per program on Linux");
  live = true;
  let tray: LinuxTray | null = null;
  let dir = "";
  try {
    const root = process.env["XDG_RUNTIME_DIR"] ?? "/tmp";
    const n = counter++;
    const name = `org.kde.StatusNotifierItem-${process.pid}-${n}`;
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

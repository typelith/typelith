// Exported D-Bus objects: a program that must *be* a service (an MPRIS player, a StatusNotifierItem and its
// dbusmenu, a BlueZ agent, a Secret Service prompt) registers interface declarations at object paths and answers the
// method calls addressed to them. Introspectable, Peer and Properties are answered by the native side from the
// declarations and the values the program pushes with `setProperty` (which emits PropertiesChanged); a declared method is
// handed to the `handler`, whose result (the Bincode-LE of the out-arguments, `Cursor` / `Out` of ./wire.ts) is sent whenever
// it settles, so it may await other D-Bus calls. The declaration text is `lith bindgen dbus --export-decls`'s
// DBUS_EXPORT_DECLS, or written by hand:
//
//   interface org.example.Player
//   method Seek x -          (name, in-signature, out-signature; "-" is none)
//   property Volume d rw     (name, type, r | rw)
//   signal Seeked x          (name, signature)
import { DBusExporter, DBusFd, type DBusExportEvent } from "lith:native:dbus";
import { Cursor, collectFds } from "./wire.js";

function closeEventFds(signature: string, body: ArrayBuffer): void {
  if (body.byteLength === 0) return;
  let handles: number[];
  try {
    handles = collectFds(signature, new Uint8Array(body));
  } catch {
    return;
  }
  for (const h of handles) {
    if (h !== 0) {
      try { DBusFd.close(h); } catch { /* already closed by handler */ }
    }
  }
}

/** A method call addressed to an exported object. */
export interface ExportedCall {
  readonly path: string;
  readonly interface: string;
  readonly member: string;
  /** The caller's unique bus name. */
  readonly sender: string;
  readonly signature: string;
  /** The in-arguments (Bincode-LE of `signature`; `h` values are `fds` handles to close). */
  readonly args: Cursor;
}

export interface ExportHandler {
  /** Answers a call with the Bincode-LE of its declared out-arguments (an empty array: none). Throw a `DBusError` for a D-Bus error reply. */
  call(call: ExportedCall): Uint8Array | Promise<Uint8Array>;
  /** A remote `Properties.Set` that was accepted (already stored and announced): the value as Bincode-LE of its type. */
  setProperty?(path: string, interface_: string, name: string, signature: string, value: Cursor): void;
  /** The bus ended the connection (it was restarted, for one): nothing is exported any more. `republish` of ./service.ts. */
  ended?(): void;
}

/** An error reply of a given D-Bus error name. */
export class DBusError extends Error {
  readonly dbusName: string;
  constructor(dbusName: string, message: string) {
    super(message);
    this.dbusName = dbusName;
  }
}

/** The out-signature of each exported method, by path then `interface.member` (the native side wants it to build the reply). */
type Outs = Map<string, Map<string, string>>;

export class DBusExport implements Disposable {
  private native: DBusExporter | null;
  private readonly outs: Outs = new Map();
  private readonly handler: ExportHandler;
  constructor(open: (events: (e: DBusExportEvent) => void) => DBusExporter, handler: ExportHandler) {
    this.handler = handler;
    this.native = open((e: DBusExportEvent): void => { void this.dispatch(e); });
  }
  private exporter(): DBusExporter {
    if (this.native === null) throw new Error("dbus export: closed");
    return this.native;
  }
  /** Exports the interface `declaration` at `path`. */
  register(path: string, declaration: string): void {
    this.exporter().register(path, declaration);
    let outs = this.outs.get(path);
    if (outs === undefined) this.outs.set(path, outs = new Map());
    let iface = "";
    for (const raw of declaration.split("\n")) {
      const line = (raw.split("#")[0] ?? "").trim();
      const t = line.split(/\s+/);
      if (t[0] === "interface" && t[1] !== undefined) iface = t[1];
      else if (t[0] === "method" && t[1] !== undefined && t[3] !== undefined) outs.set(`${iface}.${t[1]}`, t[3] === "-" ? "" : t[3]);
    }
  }
  unregister(path: string): void {
    this.exporter().unregister(path);
    this.outs.delete(path);
  }
  /** Sets a declared property (`value`: Bincode-LE of its type) and emits PropertiesChanged. */
  setProperty(path: string, interface_: string, name: string, signature: string, value: Uint8Array): void {
    this.exporter().setProperty(path, interface_, name, signature, value);
  }
  /** Emits a declared signal (`body`: Bincode-LE of `signature`). */
  emit(path: string, interface_: string, name: string, signature: string, body: Uint8Array): void {
    this.exporter().emit(path, interface_, name, signature, body);
  }
  get closed(): boolean { return this.native === null; }
  close(): void {
    const n = this.native;
    this.native = null;
    if (n !== null) n.close();
  }
  [Symbol.dispose](): void { this.close(); }

  private async dispatch(e: DBusExportEvent): Promise<void> {
    if (e.kind === 2) {
      if (this.native === null) return;
      this.close();
      this.handler.ended?.();
      return;
    }
    if (e.kind === 1) {
      if (this.native === null || e.error !== "" || this.handler.setProperty === undefined) {
        closeEventFds(e.signature, e.body);
        return;
      }
      try {
        this.handler.setProperty(e.path, e.interface, e.member, e.signature, new Cursor(new Uint8Array(e.body)));
      } catch (err) {
        closeEventFds(e.signature, e.body);
        throw err;
      }
      return;
    }
    const native = this.native;
    if (native === null) {
      closeEventFds(e.signature, e.body);
      return;
    }
    const methodOut = this.outs.get(e.path)?.get(`${e.interface}.${e.member}`);
    const out = methodOut ?? "";
    try {
      if (e.error !== "") throw new DBusError("org.freedesktop.DBus.Error.InvalidArgs", e.error);
      if (methodOut === undefined) throw new DBusError("org.freedesktop.DBus.Error.UnknownMethod", `no method ${e.interface}.${e.member}`);
      const body = await this.handler.call({ path: e.path, interface: e.interface, member: e.member, sender: e.sender, signature: e.signature, args: new Cursor(new Uint8Array(e.body)) });
      if (this.native !== null) native.complete(e.id, true, out, body, "", "");
    } catch (err) {
      closeEventFds(e.signature, e.body);
      if (this.native === null) return;
      const name = err instanceof DBusError ? err.dbusName : "org.freedesktop.DBus.Error.Failed";
      try {
        native.complete(e.id, false, "", new Uint8Array(0), name, err instanceof Error ? err.message : String(err));
      } catch (refused) {
        // the reply itself could not be sent: the native side has answered the caller with an error
        console.error(`dbus export: ${e.interface}.${e.member}: ${refused instanceof Error ? refused.message : String(refused)}`);
      }
    }
  }
}

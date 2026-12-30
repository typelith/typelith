// Per-bus connections, with a native listener only while there are signal matches. A connection the bus ended is opened
// again by the next call on it, with its matches.
import { CallbackRegistry, deliverEvent, noAttachments, reply, type CallbackMode, type Invoke, type Reply } from "@typelith/bindgen-runtime/bridge";
export type { CallbackMode, Invoke, Reply } from "@typelith/bindgen-runtime/bridge";
import { DBusConnection, DBusExporter, DBusListener, DBusSecretSession, type DBusSignal } from "lith:native:dbus";
import { DBusExport, type ExportHandler } from "./export.js";
import { SECRET_DH, SecretSession, type SecretAlgorithm } from "./secret.js";
import { Cursor, errorReply, handleReply, Out, skip } from "./wire.js";

export { fds, type FdHandle } from "./fd.js";
export { DBusError, DBusExport, type ExportedCall, type ExportHandler } from "./export.js";
export { SECRET_DH, SECRET_PLAIN, SecretSession, type SealedSecret, type SecretAlgorithm } from "./secret.js";
export { Cursor, Out, skipValue } from "./wire.js";
export { busError, SESSION, SYSTEM, dbusErrorName, dbusServiceAbsent, platformCode } from "./errors.js";

/** One entry of a `.dbus.gen.ts` member table (the shape that file exports as `DBusMember`). */
export interface DBusMember {
  readonly kind: "proxy" | "call" | "get" | "set" | "signal";
  readonly interface: string;
  readonly member: string;
  readonly in: string;
  readonly out: string;
  readonly noReply?: true;
}

/** Which bus a proxy is on (the generated `DBusBus`). */
export type Bus = { readonly kind: "session" } | { readonly kind: "system" } | { readonly kind: "address"; readonly address: string };

const BUS = "org.freedesktop.DBus";
const BUS_PATH = "/org/freedesktop/DBus";
const MAX_PROXIES = 4096;

/** The current owner of a well-known name with subscriptions: its signals carry the owner's unique name, not the name. */
interface Owner {
  readonly name: string;
  readonly rule: string;
  unique: string;
  /** NameOwnerChanged spoke since the last `GetNameOwner` went out: its answer is older. */
  changed: boolean;
  refs: number;
  /** The envelope of the AddMatch / GetNameOwner that found it. */
  ready: Promise<Uint8Array>;
}

interface Connection {
  readonly key: string;
  readonly bus: Bus;
  native: DBusConnection;
  listener: DBusListener | null;
  readonly matches: Set<Match>;
  readonly owners: Map<string, Owner>;
}

interface Proxy {
  readonly conn: Connection;
  readonly destination: string;
  readonly path: string;
}

interface Match {
  readonly proxy: Proxy;
  readonly signal: DBusMember;
  readonly rule: string;
  readonly invoke: Invoke;
  owner?: Owner;
}

const quote = (v: string): string => "'" + v.split("'").join("'\\''") + "'";

function readBus(r: Cursor): Bus {
  const tag = r.u32();
  if (tag === 0) return { kind: "session" };
  if (tag === 1) return { kind: "system" };
  if (tag === 2) return { kind: "address", address: r.str() };
  throw new RangeError("dbus transport: invalid DBusBus tag " + tag);
}

function open(bus: Bus): DBusConnection {
  return DBusConnection.open(bus.kind === "session" ? 0 : bus.kind === "system" ? 1 : 2, bus.kind === "address" ? bus.address : "");
}

const unavailable = (bus: Bus, e: unknown): Uint8Array =>
  errorReply("UNSUPPORTED_OS", `dbus transport: cannot open the ${bus.kind} bus: ${e instanceof Error ? e.message : String(e)}`);

export class DBusTransport implements AsyncDisposable {
  private readonly tables: ReadonlyArray<Readonly<Record<string, DBusMember>>>;
  private readonly connections = new Map<string, Connection>();
  private readonly proxies = new Map<bigint, Proxy>();
  private readonly proxyMatchRefs = new Map<Proxy, number>();
  private readonly matchHandles = new Map<bigint, Match>();
  private readonly callbacks = new CallbackRegistry();
  private readonly exports: DBusExport[] = [];
  private nextHandle = 1n;
  /**
   * How long a method call or a property access waits for its reply before it fails with
   * `org.freedesktop.DBus.Error.NoReply`. Unset: for ever (a call that raises a dialog waits for a person). A peer that
   * goes away fails its calls at once either way.
   */
  callTimeoutMs: number | undefined;

  /** One or more member tables (`DBUS_MEMBERS` of each `.dbus.gen.ts` the program installs this transport into). */
  constructor(...tables: ReadonlyArray<Readonly<Record<string, DBusMember>>>) {
    this.tables = tables;
  }

  /** Establish the session connection asynchronously before exporting a desktop service. */
  async connectSession(): Promise<void> {
    if (this.connections.has("session")) return;
    const native = await DBusConnection.openSession();
    if (this.connections.has("session")) native.close();
    else this.connections.set("session", { key: "session", bus: { kind: "session" }, native, listener: null, matches: new Set(), owners: new Map() });
  }

  /** The unique name of this program's connection to `bus` (opening it): what portal request paths are derived from. */
  uniqueName(bus: Bus): string {
    return this.connection(bus).native.uniqueName();
  }

  /** Opens a Secret Service session on `bus` (`org.freedesktop.Secret.Service.OpenSession`): `plain`, or the default `dh-ietf1024-sha256-aes128-cbc-pkcs7`. */
  async openSecretSession(bus: Bus, algorithm: SecretAlgorithm = SECRET_DH, destination = "org.freedesktop.secrets"): Promise<SecretSession> {
    return new SecretSession(await DBusSecretSession.open(this.connection(bus).native, destination, algorithm));
  }

  /** Makes this program a D-Bus service on `bus`: `register` interfaces, answer their calls with `handler` (./export.ts). One per connection. */
  exportObjects(bus: Bus, handler: ExportHandler): DBusExport {
    const native = this.connection(bus).native;
    const exported = new DBusExport((events) => DBusExporter.open(native, events), handler);
    this.exports.splice(0, this.exports.length, ...this.exports.filter((e) => !e.closed), exported);
    return exported;
  }

  /** Claim a service name on this transport's connection without queueing. Closing releases it. */
  async requestName(bus: Bus, name: string): Promise<boolean> {
    const out = new Out();
    out.str(name);
    out.u32(4);
    const daemon = "org.freedesktop.DBus";
    const result = await DBusConnection.call(this.connection(bus).native, daemon, "/org/freedesktop/DBus",
      daemon, "RequestName", "su", out.finish(), "u", false, this.callTimeoutMs ?? 0);
    return result[0] === 0 && new Cursor(result, 1).u32() === 1;
  }

  /** Ends every connection: live matches stop, waiting calls answer with an error. */
  async close(): Promise<void> {
    // first, so an exported object is not told the bus ended what the program itself closes
    for (const e of this.exports.splice(0)) e.close();
    for (const conn of this.connections.values()) {
      if (conn.listener !== null) conn.listener.close();
      conn.listener = null;
      conn.matches.clear();
      conn.owners.clear();
      conn.native.close();
    }
    this.connections.clear();
    this.proxies.clear();
    this.proxyMatchRefs.clear();
    this.matchHandles.clear();
    this.callbacks.clear();
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }

  // ---- Transport ----

  call(method: string, request: Uint8Array, _attachments: readonly Uint8Array[]): Reply {
    const m = this.member(method);
    if (m.kind !== "proxy") return reply(errorReply("INTERNAL", `dbus transport: ${method} is not synchronous`));
    return reply(this.proxy(new Cursor(request)));
  }

  async callAsync(method: string, request: Uint8Array, _attachments: readonly Uint8Array[], _main: boolean): Promise<Reply> {
    return reply(await this.perform(method, this.member(method), new Cursor(request), []));
  }

  async execBatch(program: Uint8Array, _attachments: readonly Uint8Array[], main: boolean): Promise<Reply> {
    const r = new Cursor(program);
    // cut the program into operations first: a malformed one runs nothing
    const ops: Array<{ readonly m: DBusMember; readonly method: string; readonly start: number; readonly end: number; readonly callbackId?: bigint }> = [];
    while (r.u8() === 1) {
      const method = r.str();
      const m = this.member(method);
      const start = r.at;
      let callbackId: bigint | undefined;
      if (m.kind === "proxy") {
        readBus(r);
        r.str();
        r.str();
      } else {
        if (r.u8() === 0) r.u64();
        else r.u32();
        if (m.kind === "signal") callbackId = r.u64();
        else if (m.kind !== "get") skip(m.in, r);
      }
      ops.push(callbackId === undefined ? { m, method, start, end: r.at } : { m, method, start, end: r.at, callbackId });
    }
    r.end();
    const results: bigint[] = [];
    const createdHandles: bigint[] = [];
    const out = new Out();
    out.u8(0);
    const rollback = async (unreachedFrom: number): Promise<void> => {
      for (let j = unreachedFrom; j < ops.length; j++) {
        const cbId = ops[j]!.callbackId;
        if (cbId !== undefined) this.callbacks.take(cbId);
      }
      for (let j = createdHandles.length - 1; j >= 0; j--) {
        await this.release(createdHandles[j]!, main);
      }
    };
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      let envelope: Uint8Array;
      try {
        envelope = await this.perform(op.method, op.m, new Cursor(program.subarray(op.start, op.end)), results);
      } catch (err) {
        await rollback(i + 1);
        throw err;
      }
      if (envelope[0] !== 0) {
        await rollback(i + 1);
        return reply(envelope);
      }
      // a handle result (proxy / signal) may be an argument of a later operation
      const handle = op.m.kind === "proxy" || op.m.kind === "signal" ? new Cursor(envelope, 2).u64() : 0n;
      if (handle !== 0n) createdHandles.push(handle);
      results.push(handle);
      out.bytes(envelope.subarray(1));
    }
    return reply(out.finish());
  }

  callback(_mode: CallbackMode, invoke: Invoke): bigint {
    return this.callbacks.add(invoke);
  }

  async release(handle: bigint, _main: boolean): Promise<void> {
    if (this.proxies.delete(handle)) return;
    const match = this.matchHandles.get(handle);
    if (match === undefined) return;
    this.matchHandles.delete(handle);
    const { conn } = match.proxy;
    this.detach(match);
    if (this.connections.get(conn.key) === conn) await DBusConnection.removeMatch(conn.native, match.rule);
  }

  private detach(match: Match): void {
    const conn = match.proxy.conn;
    if (conn.matches.delete(match)) {
      const refs = (this.proxyMatchRefs.get(match.proxy) ?? 1) - 1;
      if (refs <= 0) this.proxyMatchRefs.delete(match.proxy);
      else this.proxyMatchRefs.set(match.proxy, refs);
    }
    const owner = match.owner;
    if (owner !== undefined && --owner.refs === 0 && conn.owners.get(owner.name) === owner) {
      conn.owners.delete(owner.name);
      if (!conn.native.closed()) void DBusConnection.removeMatch(conn.native, owner.rule);
    }
    if (conn.matches.size === 0 && conn.listener !== null) {
      conn.listener.close();
      conn.listener = null;
    }
  }

  // ---- members ----

  private member(method: string): DBusMember {
    for (const t of this.tables) {
      const m = t[method];
      if (m !== undefined) return m;
    }
    throw new RangeError(`dbus transport: "${method}" is not in a member table`);
  }

  private connection(bus: Bus): Connection {
    const key = bus.kind === "address" ? "address:" + bus.address : bus.kind;
    let conn = this.connections.get(key);
    if (conn === undefined) {
      conn = { key, bus, native: open(bus), listener: null, matches: new Set(), owners: new Map() };
      this.connections.set(key, conn);
    } else if (conn.native.closed()) {
      this.ended(conn);
      conn.native = open(bus);
      if (conn.matches.size !== 0) this.listen(conn);
      for (const o of conn.owners.values()) {
        o.unique = "";
        o.ready = this.resolve(conn, o);
        void o.ready.then((r) => { if (r[0] !== 0) console.error(`dbus transport: lost track of the owner of ${o.name}; its signals are dropped`); });
      }
      for (const m of conn.matches) void this.rematch(conn, m);
    }
    return conn;
  }

  private async rematch(conn: Connection, match: Match): Promise<void> {
    const added = await DBusConnection.addMatch(conn.native, match.rule);
    if (added[0] === 0 || !conn.matches.has(match)) return;
    console.error(`dbus transport: the ${conn.bus.kind} bus refused to resume ${match.signal.interface}.${match.signal.member}; the subscription ends`);
    this.detach(match);
  }

  private watch(conn: Connection, name: string): Owner {
    let owner = conn.owners.get(name);
    if (owner === undefined) {
      const rule = `type='signal',sender='${BUS}',interface='${BUS}',member='NameOwnerChanged',path='${BUS_PATH}',arg0=${quote(name)}`;
      owner = { name, rule, unique: "", changed: false, refs: 0, ready: Promise.resolve(new Uint8Array(1)) };
      conn.owners.set(name, owner);
      owner.ready = this.resolve(conn, owner);
    }
    owner.refs++;
    return owner;
  }

  private async resolve(conn: Connection, owner: Owner): Promise<Uint8Array> {
    const native = conn.native;
    const added = await DBusConnection.addMatch(native, owner.rule);
    if (added[0] !== 0) return added;
    owner.changed = false;
    const args = new Out();
    args.str(owner.name);
    const got = await DBusConnection.call(native, BUS, BUS_PATH, BUS, "GetNameOwner", "s", args.finish(), "s", false, 0);
    // nobody owns it (yet): NameOwnerChanged will say who does
    if (got[0] !== 0) return new Cursor(got, 1).str() === BUS + ".Error.NameHasNoOwner" ? added : got;
    if (!owner.changed) owner.unique = new Cursor(got, 1).str();
    return added;
  }

  /** The bus ended the connection: its listener no longer keeps the program alive. */
  private ended(conn: Connection): void {
    if (conn.listener === null) return;
    conn.listener.close();
    conn.listener = null;
    console.error(`dbus transport: the ${conn.bus.kind} bus closed the connection; its signals resume with the next call`);
  }

  private listen(conn: Connection): void {
    const native = conn.native;
    conn.listener = DBusListener.open(native, (s: DBusSignal): void => {
      const listener = conn.listener;
      if (listener === null || conn.native !== native) return;
      if (s.interface === "") return this.ended(conn);
      try { this.deliver(conn, s, listener); }
      finally { if (s.ticket !== 0) listener.finish(s.ticket); }
    });
  }

  /** A handle argument: u8 0 + u64 handle, or (in a batch) u8 1 + u32 index of an earlier operation's result. */
  private handleArg(r: Cursor, results: readonly bigint[]): bigint {
    const tag = r.u8();
    if (tag === 0) return r.u64();
    if (tag === 1) {
      const h = results[r.u32()];
      if (h === undefined) throw new RangeError("dbus transport: a batch slot that is not an earlier result");
      return h;
    }
    throw new RangeError("dbus transport: invalid handle tag " + tag);
  }

  private proxy(r: Cursor): Uint8Array {
    const bus = readBus(r);
    const destination = r.str();
    const path = r.str();
    r.end();
    let conn: Connection;
    try {
      conn = this.connection(bus);
    } catch (e) {
      return unavailable(bus, e);
    }
    const h = this.nextHandle++;
    this.proxies.set(h, { conn, destination, path });
    if (this.proxies.size > MAX_PROXIES) {
      for (const [oldHandle, oldProxy] of this.proxies) {
        if (this.proxies.size <= MAX_PROXIES) break;
        if ((this.proxyMatchRefs.get(oldProxy) ?? 0) === 0) {
          this.proxies.delete(oldHandle);
        }
      }
    }
    return handleReply(h);
  }

  private async perform(method: string, m: DBusMember, r: Cursor, slots: readonly bigint[]): Promise<Uint8Array> {
    if (m.kind === "proxy") return this.proxy(r);
    const proxyHandle = this.handleArg(r, slots);
    const p = this.proxies.get(proxyHandle);
    const invoke = m.kind === "signal" ? this.callbacks.take(r.u64()) : undefined;
    if (p === undefined) return errorReply("INTERNAL", `dbus transport: ${method} on a closed proxy`);
    // Refresh LRU position so actively used proxies outlive discarded one-shot proxies.
    this.proxies.delete(proxyHandle);
    this.proxies.set(proxyHandle, p);
    const args = r.rest();
    let native: DBusConnection;
    try {
      native = this.connection(p.conn.bus).native;
    } catch (e) {
      return unavailable(p.conn.bus, e);
    }
    const limit = this.callTimeoutMs ?? 0;
    if (limit !== 0 && !(Number.isInteger(limit) && limit > 0 && limit <= 0xffffffff)) throw new RangeError("dbus transport: invalid callTimeoutMs " + limit);
    switch (m.kind) {
      case "call":
        return await DBusConnection.call(native, p.destination, p.path, m.interface, m.member, m.in, args, m.out, m.noReply === true, limit);
      case "get":
        return await DBusConnection.getProperty(native, p.destination, p.path, m.interface, m.member, m.out, limit);
      case "set":
        return await DBusConnection.setProperty(native, p.destination, p.path, m.interface, m.member, m.in, args, limit);
      case "signal":
        if (args.length) throw new RangeError("dbus transport: trailing signal arguments");
        if (invoke === undefined) return errorReply("INTERNAL", "dbus transport: an unregistered signal handler");
        return this.subscribe(m, p, invoke);
    }
  }

  private async subscribe(m: DBusMember, p: Proxy, invoke: Invoke): Promise<Uint8Array> {
    let rule = `type='signal',interface=${quote(m.interface)},member=${quote(m.member)},path=${quote(p.path)}`;
    if (p.destination !== "") rule += `,sender=${quote(p.destination)}`;
    const conn = p.conn;
    const match: Match = { proxy: p, signal: m, rule, invoke };
    // listen before the rule exists, so no signal it selects is missed
    if (conn.listener === null) this.listen(conn);
    conn.matches.add(match);
    this.proxyMatchRefs.set(p, (this.proxyMatchRefs.get(p) ?? 0) + 1);
    try {
      const destination = p.destination;
      if (destination !== "" && destination !== BUS && !destination.startsWith(":")) {
        match.owner = this.watch(conn, destination);
        const found = await match.owner.ready;
        if (found[0] !== 0) { this.detach(match); return found; }
        if (!conn.matches.has(match)) return errorReply("INTERNAL", "dbus transport: connection closed");
      }
      const added = await DBusConnection.addMatch(conn.native, rule);
      if (added[0] !== 0) { this.detach(match); return added; }
      if (!conn.matches.has(match)) return errorReply("INTERNAL", "dbus transport: connection closed");
      const h = this.nextHandle++;
      this.matchHandles.set(h, match);
      return handleReply(h);
    } catch (error) {
      this.detach(match);
      throw error;
    }
  }

  private deliver(conn: Connection, s: DBusSignal, listener: DBusListener): void {
    if (s.sender === BUS && s.interface === BUS && s.member === "NameOwnerChanged" && s.signature === "sss") {
      try {
        const r = new Cursor(new Uint8Array(s.body));
        const owner = conn.owners.get(r.str());
        r.str();
        if (owner !== undefined) {
          owner.unique = r.str();
          owner.changed = true;
        }
      } catch (x) {
        console.error("dbus NameOwnerChanged failed:", x);
      }
    }
    for (const match of [...conn.matches]) {
      if (!conn.matches.has(match)) continue;
      const { proxy, signal: m, invoke, owner } = match;
      if (m.interface !== s.interface || m.member !== s.member || proxy.path !== s.path) continue;
      // Only the proxy's destination: another service at the same path, or a signal sent straight to us, is not it.
      // ("": a peer connection without a bus, where messages carry no names.)
      if (proxy.destination !== "" && s.sender !== (owner === undefined ? proxy.destination : owner.unique)) continue;
      if (s.error !== "" || s.signature !== m.in) {
        console.error(`dbus transport: dropped ${s.interface}.${s.member} from ${s.sender}: ${s.error !== "" ? s.error : `signature "${s.signature}", the interface says "${m.in}"`}`);
        continue;
      }
      try {
        const payload = s.ticket === 0 ? new Uint8Array(s.body) : listener.claim(s.ticket);
        deliverEvent("dbus", invoke, payload);
      } catch (x) {
        console.error("dbus callback failed:", x);
      }
    }
  }
}

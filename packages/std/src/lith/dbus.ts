// `dbus` of lith:ffi: the services of a D-Bus, and services of one's own.
//
//   import { dbus } from "lith:ffi";
//   using bus = await dbus.system();
//   const power = bus.object("org.freedesktop.UPower", "/org/freedesktop/UPower/devices/DisplayDevice").interface("org.freedesktop.UPower.Device");
//   const percentage = await power.get("Percentage", "d"); // number
//
// A signature is a string literal, and the types of TypeScript follow from it (`Value`, `Input`). The code here walks the same
// text at run time: `write` and `read` are the only two places that know what a code of a signature means. What comes from the other side is
// compared with the signature first, so a value has its declared type or there is an error.
//
// The last overload of a generic function takes `Nobody`, so no call means it. It is the type that the compiler writes for the function: the types of
// the other depend on the type parameter in a way that its model does not have.
//
// lith:ffi exports this file as one namespace, so a program without `dbus` has nothing of it. The messages are made in Rust (crates/lith-bus-rt).
import { BusConnection, BusFd, BusInbox, BusValues, type BusEvent, type BusMessage } from "lith:internal:system";

// ---- Signatures

interface Codes {
  y: number; n: number; q: number; i: number; u: number; d: number;
  b: boolean;
  s: string; o: string; g: string;
  v: Variant;
  h: FileDescriptor;
}
// `In`: what a program may give. It is wider than what it gets.
type Long<In> = In extends true ? bigint | number : bigint;
type List<T, In> = In extends true ? readonly T[] : T[];
type Dictionary<K, V, In> = In extends true ? ReadonlyMap<K, V> : Map<K, V>;
type Code<C, In> = C extends keyof Codes ? Codes[C] : C extends "x" | "t" ? Long<In> : never;
/** The type at the start of a signature, and what is left of it, or null: the recursion would not end with `never`, which extends every tuple. */
type First<S, In> =
  S extends `ay${infer R}` ? [Uint8Array, R] :
  S extends `a{${infer K}${infer R}` ? First<R, In> extends [infer V, `}${infer Q}`] ? [Dictionary<Code<K, In>, V, In>, Q] : null :
  S extends `a${infer R}` ? First<R, In> extends [infer T, infer Q] ? [List<T, In>, Q] : null :
  S extends `(${infer R}` ? Fields<R, In, []> :
  S extends `${infer C}${infer R}` ? [Code<C, In>, R] : null;
type Fields<S, In, T extends unknown[]> =
  S extends `)${infer R}` ? [T, R] : First<S, In> extends [infer V, infer R] ? Fields<R, In, [...T, V]> : null;
type All<S, In, T extends unknown[]> =
  S extends "" ? T : First<S, In> extends [infer V, infer R] ? All<R, In, [...T, V]> : never;
type Tuple<T> = T extends unknown[] ? T : never;
/** More arguments than any method has, so that an error of a call is not explained with this overload. */
type Nobody = [never, never, never, never, never, never, never, never, never];

/** What a value of one D-Bus type is in TypeScript: `Value<"a{sv}">` is `Map<string, Variant>`. */
export type Value<S extends string> = string extends S ? unknown : First<S, false> extends [infer T, ""] ? T : never;
/** What may be given for a value of one D-Bus type: a 64-bit integer also as a number, lists and maps also read-only. */
export type Input<S extends string> = string extends S ? unknown : First<S, true> extends [infer T, ""] ? T : never;
/** The values of a signature of any number of types. */
export type Values<S extends string> = string extends S ? unknown[] : Tuple<All<S, false, []>>;
export type Inputs<S extends string> = string extends S ? unknown[] : Tuple<All<S, true, []>>;
/** What a method returns: nothing for `""`, the value of one type, a tuple for more. */
export type Result<S extends string> = string extends S ? unknown : Values<S> extends [] ? void : Values<S> extends [infer T] ? T : Values<S>;

export interface MethodDefinition {
  /** The signature of each argument. */
  readonly arguments: readonly string[];
  /** The signature of the result: `""` for none, several types for a tuple. */
  readonly return: string;
  /** The service sends no answer. The promise resolves when the call is sent. */
  readonly noReply?: boolean;
  /** How many milliseconds this call waits for its answer before it fails with `org.freedesktop.DBus.Error.NoReply`. Overrides the connection's timeout. */
  readonly timeout?: number;
}
export type Arguments<A extends readonly string[]> = { -readonly [K in keyof A]: Input<A[K]> };
export type Method<D extends MethodDefinition> = (...args: Arguments<D["arguments"]>) => Promise<Result<D["return"]>>;

// ---- Values

/** An error of D-Bus. `name` is its name there, such as `org.freedesktop.DBus.Error.AccessDenied`; throw one in an exported method to answer with it. */
export class DBusError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

/** A value with its own signature (`v`). */
export class Variant {
  readonly signature: string;
  readonly value: unknown;
  /** @internal */
  constructor(signature: string, value: unknown) {
    this.signature = signature;
    this.value = value;
  }
  /** The value if it has this signature, else a `TypeError`. */
  get<const S extends string>(signature: S): Value<S>;
  /** @internal */
  get(...args: Nobody): never;
  get(signature: string): unknown {
    if (signature !== this.signature) throw new TypeError(`The variant is "${this.signature}", not "${signature}"`);
    return this.value;
  }
}
/** A variant to send. */
export function variant<const S extends string>(signature: S, value: Input<S>): Variant;
/** @internal */
export function variant(...args: Nobody): never;
export function variant(signature: string, value: unknown): Variant {
  return new Variant(signature, value);
}

/**
 * An open file (`h`). It is closed by `close` or `using`, and when it is collected. One that is sent stays open here: the other
 * side gets its own. One that came belongs to the program.
 */
export class FileDescriptor implements Disposable {
  #fd: BusFd;
  /** @internal */
  constructor(fd: BusFd) { this.#fd = fd; }
  /** @internal */
  static nativeOf(descriptor: FileDescriptor): BusFd { return descriptor.#fd; }

  /** A descriptor of its own for a file that is open in this process, such as the `fd` of a `FileHandle` of lith:fs. */
  static duplicate(number: number): FileDescriptor { return new FileDescriptor(BusFd.duplicate(number)); }
  /** A pipe: what is written to the second can be read from the first. */
  static pipe(): [FileDescriptor, FileDescriptor] {
    const ends = BusFd.pipe();
    return [new FileDescriptor(ends[0]!), new FileDescriptor(ends[1]!)];
  }
  /** The number of the descriptor in this process, for a C function. -1 once closed. */
  get number(): number { return this.#fd.number(); }
  /** Up to `max` bytes, at least one. None at the end of the file. */
  read(max = 65536): Promise<Uint8Array> { return this.#fd.read(max); }
  /** All of `bytes`. */
  write(bytes: Uint8Array): Promise<void> { return this.#fd.write(bytes); }
  /** A read that waits fails. */
  close(): void { this.#fd.close(); }
  [Symbol.dispose](): void { this.close(); }
}

/** A place in a signature. */
class Walk {
  at = 0;
  readonly text: string;
  constructor(text: string) { this.text = text; }
  next(): string { return this.text.charAt(this.at++); }
  get done(): boolean { return this.at === this.text.length; }
  /** Steps over one type and returns it. */
  type(): string {
    const start = this.at, code = this.next();
    if (code === "a") {
      if (this.text.charAt(this.at) === "{") {
        this.at++;
        if (!"ybnqiuxtdsogh".includes(this.next() || "?")) this.fail();
        this.type();
        if (this.next() !== "}") this.fail();
      } else this.type();
    } else if (code === "(") {
      do this.type(); while (this.text.charAt(this.at) !== ")");
      this.at++;
    } else if (code === "" || !"ybnqiuxtdsoghv".includes(code)) this.fail();
    return this.text.slice(start, this.at);
  }
  fail(): never { throw new TypeError(`"${this.text}" is not a D-Bus signature`); }
}

/** The types of a signature, each with its text. */
function typesOf(signature: string): string[] {
  const walk = new Walk(signature), types: string[] = [];
  while (!walk.done) types.push(walk.type());
  return types;
}
/** `signature`, which has to be of one type. */
function single(signature: string): string {
  if (typesOf(signature).length !== 1) throw new TypeError(`"${signature}" is not the signature of one value`);
  return signature;
}

const INT64 = 1n << 63n;

/** Puts `value` on the stack as the type at `walk`. */
function write(out: BusValues, walk: Walk, value: unknown, what: string): void {
  const start = walk.at, code = walk.next();
  let fits = false;
  switch (code) {
    case "y": case "n": case "q": case "i": case "u": case "d":
      fits = typeof value === "number" && out.number(code, value);
      break;
    case "x": case "t": {
      const long = typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : value;
      if (typeof long !== "bigint") break;
      if (code === "x") {
        fits = long >= -INT64 && long < INT64;
        if (fits) out.int64(long);
      } else {
        fits = long >= 0n && long < 2n * INT64;
        if (fits) out.uint64(long);
      }
      break;
    }
    case "b":
      fits = typeof value === "boolean";
      if (typeof value === "boolean") out.boolean(value);
      break;
    case "s": case "o": case "g":
      fits = typeof value === "string" && out.string(code, value);
      break;
    case "v":
      fits = value instanceof Variant;
      if (value instanceof Variant) {
        write(out, new Walk(single(value.signature)), value.value, what);
        out.variant();
      }
      break;
    case "h":
      fits = value instanceof FileDescriptor;
      if (value instanceof FileDescriptor) out.fd(FileDescriptor.nativeOf(value));
      break;
    case "(": {
      let count = 0;
      const fields: readonly unknown[] = Array.isArray(value) ? value : [];
      for (; walk.text.charAt(walk.at) !== ")"; count++) {
        if (count >= fields.length) break;
        write(out, walk, fields[count], what);
      }
      fits = count === fields.length && walk.next() === ")";
      if (fits) out.structure(count);
      break;
    }
    case "a": {
      const item = walk.at;
      if (walk.text.charAt(item) === "{") {
        walk.at = start;
        walk.type();
        const end = walk.at, key = walk.text.charAt(item + 1);
        fits = value instanceof Map;
        if (fits) {
          const entries = value as ReadonlyMap<unknown, unknown>;
          for (const [k, v] of entries) {
            walk.at = item + 1;
            write(out, walk, k, what);
            write(out, walk, v, what);
          }
          out.dictionary(key, walk.text.slice(item + 2, end - 1), entries.size);
        }
        walk.at = end;
      } else {
        const element = walk.type(), end = walk.at;
        if (element === "y") {
          fits = value instanceof Uint8Array;
          if (value instanceof Uint8Array) out.bytes(value);
        } else if (Array.isArray(value)) {
          fits = true;
          const items: readonly unknown[] = value;
          for (const v of items) {
            walk.at = item;
            write(out, walk, v, what);
          }
          out.array(element, items.length);
        }
        walk.at = end;
      }
    }
  }
  if (fits) return;
  walk.at = start;
  throw new TypeError(`${what} must be "${walk.type()}"`);
}

/** The next value of a message, which is of the type at `walk`. */
function read(from: BusMessage, walk: Walk): unknown {
  const code = walk.next();
  switch (code) {
    case "x": return from.int64();
    case "t": return from.uint64();
    case "b": return from.boolean();
    case "s": case "o": case "g": return from.string();
    case "v": {
      const signature = from.string();
      return new Variant(signature, read(from, new Walk(signature)));
    }
    case "h": return new FileDescriptor(from.fd());
    case "(": {
      const fields: unknown[] = [];
      while (walk.text.charAt(walk.at) !== ")") fields.push(read(from, walk));
      walk.at++;
      return fields;
    }
    case "a": {
      const item = walk.at;
      if (walk.text.charAt(item) === "y") {
        walk.at++;
        return from.bytes();
      }
      const count = from.count();
      if (walk.text.charAt(item) === "{") {
        const map = new Map<unknown, unknown>();
        for (let i = 0; i < count; i++) {
          walk.at = item + 1;
          const key = read(from, walk);
          map.set(key, read(from, walk));
        }
        walk.at = item - 1;
        walk.type();
        return map;
      }
      const list: unknown[] = [];
      for (let i = 0; i < count; i++) {
        walk.at = item;
        list.push(read(from, walk));
      }
      walk.at = item;
      walk.type();
      return list;
    }
    default: return from.number();
  }
}
function readAll(from: BusMessage): unknown[] {
  const walk = new Walk(from.signature()), values: unknown[] = [];
  while (!walk.done) values.push(read(from, walk));
  return values;
}
function writeAll(types: readonly string[], values: readonly unknown[], what: (index: number) => string): BusValues {
  if (values.length !== types.length) throw new TypeError(`${what(-1)} takes ${types.length} values, got ${values.length}`);
  const out = new BusValues();
  types.forEach((type, i) => { write(out, new Walk(type), values[i], what(i)); });
  return out;
}
/** What a method with the result `signature` returns. */
const resultOf = (signature: string, values: unknown[]): unknown => signature === "" ? undefined : typesOf(signature).length === 1 ? values[0] : values;

// ---- The connection

const BUS = "org.freedesktop.DBus", BUS_PATH = "/org/freedesktop/DBus", PROPERTIES = BUS + ".Properties";

export interface ConnectOptions {
  /** How many milliseconds a call waits for its answer before it fails with `org.freedesktop.DBus.Error.NoReply`. Without it there is no limit: a call may wait for a person. One to a service that goes away fails at once either way. */
  readonly timeout?: number;
}

/** The bus of the whole system. */
export async function system(options?: ConnectOptions): Promise<Bus> {
  return connect(BusConnection.systemAddress(), options);
}
/** The bus of the user's session. */
export async function session(options?: ConnectOptions): Promise<Bus> {
  return connect(address(() => BusConnection.sessionAddress()), options);
}
function checkTimeout(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined;
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 0xffffffff) throw new RangeError("timeout must be a positive integer");
  return timeout;
}

/** The bus at an address such as `unix:path=/run/user/1000/bus`. */
export async function connect(address: string, options: ConnectOptions = {}): Promise<Bus> {
  const timeout = checkTimeout(options.timeout) ?? 0;
  let native: BusConnection;
  try {
    native = await BusConnection.open(address);
  } catch (e) {
    throw noBus(e);
  }
  return new Bus(new Connection(native, timeout));
}
function address(of: () => string): string {
  try {
    return of();
  } catch (e) {
    throw noBus(e);
  }
}
const noBus = (e: unknown): DBusError => new DBusError(BUS + ".Error.NoServer", `There is no bus to connect to: ${e instanceof Error ? e.message : String(e)}`);
const ended = (): DBusError => new DBusError(BUS + ".Error.Disconnected", "The bus ended the connection");

/** The program that has a name. A signal carries the unique name of its sender, and a name can pass to another program. */
interface Owner {
  subscriptions: number;
  /** The unique name, "" for nobody. */
  unique: string;
  /** Until the bus has said who it is: every unique name it was said to be, and the signals that wait for that. */
  asking: { readonly names: Set<string>; readonly signals: (() => void)[] } | undefined;
}

interface Service {
  readonly methods: { readonly [name: string]: ExportedMethod };
  readonly properties: { readonly [name: string]: ExportedProperty };
  end(): void;
}

class Connection {
  readonly native: BusConnection;
  readonly #timeout: number;
  /** Open while there is a subscription or an exported object, because it keeps the program running. */
  #inbox: BusInbox | undefined;
  readonly #subscriptions = new Set<Subscription>();
  readonly #services = new Map<string, Service>();
  readonly #owners = new Map<string, Owner>();
  /** Ends the subscriptions of iterators that nobody has any more. */
  readonly collected = new FinalizationRegistry<Subscription>(s => { this.unsubscribe(s); });

  constructor(native: BusConnection, timeout: number) {
    this.native = native;
    this.#timeout = timeout;
  }

  /** Calls a method. It is sent before this returns. */
  async call(destination: string, path: string, interface_: string, member: string, values: BusValues, result: string, noReply = false, timeout = this.#timeout): Promise<unknown[]> {
    const reply = await this.native.call(destination, path, interface_, member, values, noReply, timeout);
    const error = reply.errorName();
    if (error !== undefined) throw new DBusError(error, reply.string());
    if (noReply) return [];
    if (reply.signature() !== result) throw new TypeError(`${interface_}.${member} returned "${reply.signature()}", not "${result}"`);
    return readAll(reply);
  }
  /** Calls a method of the bus itself. */
  ask(member: string, types: readonly string[], args: readonly unknown[], result: string): Promise<unknown[]> {
    return this.call(BUS, BUS_PATH, BUS, member, writeAll(types, args, () => member), result);
  }

  inbox(): BusInbox {
    if (this.native.closed()) throw ended();
    return this.#inbox ??= BusInbox.open(this.native, e => { this.#receive(e); });
  }
  /** Closes the inbox when nothing needs it. */
  #settle(): void {
    if (this.#subscriptions.size > 0 || this.#services.size > 0) return;
    this.#inbox?.close();
    this.#inbox = undefined;
  }

  close(error?: DBusError): void {
    for (const s of [...this.#subscriptions]) s.end(error);
    for (const s of [...this.#services.values()]) s.end();
    this.#subscriptions.clear();
    this.#services.clear();
    this.#owners.clear();
    this.#settle();
    this.native.close();
  }

  #receive(e: BusEvent): void {
    const inbox = this.#inbox;
    if (inbox === undefined) return;
    if (e.kind === 3) return this.close(ended());
    const message = inbox.take(e.ticket);
    if (e.kind === 0) this.#signal(message);
    else if (e.kind === 1) void this.#answer(inbox, e.call, message);
    else {
      const [value] = readAll(message);
      this.#services.get(message.path() + " " + message.interface())?.properties[message.member()]?.write?.(value);
    }
  }

  // Signals

  subscribe(s: Subscription): void {
    this.inbox();
    this.#subscriptions.add(s);
    // The rules are on their way before this returns, so nothing is missed that a later call causes.
    const rules: Promise<unknown>[] = [this.ask("AddMatch", ["s"], [s.rule], "")];
    if (s.named) {
      const owner = this.#owners.get(s.sender);
      if (owner === undefined) rules.push(this.#watch(s.sender));
      else owner.subscriptions++;
    }
    Promise.all(rules).catch((e: unknown) => {
      if (!this.#subscriptions.has(s)) return;
      s.end(e);
      this.unsubscribe(s);
    });
  }

  unsubscribe(s: Subscription): void {
    if (!this.#subscriptions.delete(s)) return;
    const rules = [s.rule], owner = this.#owners.get(s.sender);
    if (s.named && owner !== undefined && --owner.subscriptions === 0) {
      this.#owners.delete(s.sender);
      rules.push(ownerRule(s.sender));
    }
    if (!this.native.closed()) for (const rule of rules) this.ask("RemoveMatch", ["s"], [rule], "").catch(() => {}); // the connection ended: so did the rule
    this.#settle();
  }

  async #watch(name: string): Promise<void> {
    const asking = { names: new Set<string>(), signals: [] as (() => void)[] };
    const owner: Owner = { subscriptions: 1, unique: "", asking };
    this.#owners.set(name, owner);
    const watched = this.ask("AddMatch", ["s"], [ownerRule(name)], "");
    const asked = this.ask("GetNameOwner", ["s"], [name], "s").catch((e: unknown) => {
      // nobody has the name yet; NameOwnerChanged will say who gets it
      if (e instanceof DBusError && e.name === BUS + ".Error.NameHasNoOwner") return [""];
      throw e;
    });
    const unique = (await Promise.all([watched, asked]))[1][0] as string;
    // what NameOwnerChanged said meanwhile is newer
    if (asking.names.size === 0) owner.unique = unique;
    asking.names.add(unique);
    for (const signal of asking.signals) signal();
    owner.asking = undefined;
  }

  #signal(message: BusMessage): void {
    const sender = message.sender(), path = message.path(), interface_ = message.interface(), member = message.member();
    if (sender === BUS && interface_ === BUS && member === "NameOwnerChanged" && message.signature() === "sss") {
      const [name, before, after] = readAll(message.copy()) as [string, string, string];
      const owner = this.#owners.get(name);
      if (owner !== undefined) {
        owner.unique = after;
        owner.asking?.names.add(before).add(after);
      }
    }
    for (const s of this.#subscriptions) {
      if (s.member !== member || s.interface !== interface_ || s.path !== path) continue;
      const owner = s.named ? this.#owners.get(s.sender) : undefined, asking = owner?.asking;
      // each gets values, and descriptors, of its own
      const own = message.copy();
      // another program can send a signal of the same name, and one can be sent straight to us
      if (asking !== undefined) asking.signals.push(() => { if (asking.names.has(sender)) this.#deliver(s, own); });
      else if (sender === (owner === undefined ? s.sender : owner.unique)) this.#deliver(s, own);
    }
  }
  #deliver(s: Subscription, message: BusMessage): void {
    s.receive(message);
    if (s.ended) this.unsubscribe(s);
  }

  // Exported objects

  /** Exports an interface; the lists are those of `BusInbox.declare`. */
  serve(key: string, path: string, interface_: string, methods: string[], properties: string[], signals: string[], service: Service): void {
    try {
      this.inbox().declare(path, interface_, methods, properties, signals);
      this.#services.set(key, service);
    } finally {
      this.#settle();
    }
  }
  /** The inbox for an object that is exported. */
  serving(key: string): BusInbox {
    if (this.#inbox === undefined || !this.#services.has(key)) throw new Error(`${key} is not exported any more`);
    return this.#inbox;
  }
  withdraw(key: string, path: string, interface_: string): void {
    const service = this.#services.get(key);
    if (service === undefined) return;
    this.#services.delete(key);
    this.#inbox?.withdraw(path, interface_);
    service.end();
    this.#settle();
  }

  async #answer(inbox: BusInbox, call: number, message: BusMessage): Promise<void> {
    const name = message.member(), method = this.#services.get(message.path() + " " + message.interface())?.methods[name];
    let answer: BusValues | DBusError;
    try {
      if (method === undefined) throw new DBusError(BUS + ".Error.UnknownMethod", "There is no method " + name);
      const result = await method.call(...readAll(message)), types = typesOf(method.return);
      const values = types.length === 0 ? [] : types.length === 1 ? [result] : result;
      if (!Array.isArray(values)) throw new TypeError(`${name} must return "${method.return}"`);
      answer = writeAll(types, values, () => "The result of " + name);
    } catch (e) {
      answer = e instanceof DBusError ? e : new DBusError(BUS + ".Error.Failed", e instanceof Error ? e.message : String(e));
    }
    if (this.#inbox !== inbox) return;
    try {
      if (answer instanceof DBusError) inbox.refuse(call, answer.name, answer.message);
      else inbox.answer(call, answer);
    } catch (e) {
      // the caller has an error already; only this program can repair it
      console.error(`The answer of ${message.interface()}.${name} could not be sent:`, e);
    }
  }
}

const quoted = (text: string): string => "'" + text.replaceAll("'", "'\\''") + "'";
const ownerRule = (name: string): string => `type='signal',sender='${BUS}',path='${BUS_PATH}',interface='${BUS}',member='NameOwnerChanged',arg0=${quoted(name)}`;

/** A connection to a bus. `close` or `using` ends it, and so does the collector when neither it nor anything made from it is used any more. */
export class Bus implements Disposable {
  readonly #connection: Connection;
  /** @internal */
  constructor(connection: Connection) { this.#connection = connection; }

  /** The name of this connection on the bus, such as `:1.42`. */
  get uniqueName(): string { return this.#connection.native.uniqueName(); }
  /** The connection has ended. Every call fails. */
  get closed(): boolean { return this.#connection.native.closed(); }

  /** An object of a service. Nothing is sent, so it need not be there. */
  object(service: string, path: string): RemoteObject {
    return new RemoteObject(this.#connection, service, path);
  }

  /**
   * Makes an object of this program callable by others. It is there, and keeps the program running, until it is disposed
   * of or the connection ends. Claim a name for it with `requestName` after that, so that nobody finds the name without the object.
   */
  export<const A extends ArgumentTypes, const R extends Types, const P extends Types, const G extends Types>(
    path: string, interface_: string, definition: ExportDefinition<A, R, P, G>,
  ): Exported<{ [K in keyof P]: Input<P[K]> }, { [K in keyof G]: Inputs<G[K]> }>;
  /** @internal */
  export(...args: Nobody): never;
  export(path: string, interface_: string, definition: unknown): unknown {
    const { methods = {}, properties = {}, signals = {} } = definition as AnyExport;
    return new Exported(this.#connection, path, interface_, methods, properties, signals);
  }

  /** Claims a name for this connection. When another program has it, that is a `DBusError` named `dev.typelith.Error.NameTaken`. */
  async requestName(name: string): Promise<BusName> {
    const DO_NOT_QUEUE = 4, OWNER = 1, ALREADY_OWNER = 4;
    const [answer] = await this.#connection.ask("RequestName", ["s", "u"], [name, DO_NOT_QUEUE], "u");
    if (answer !== OWNER && answer !== ALREADY_OWNER) throw new DBusError("dev.typelith.Error.NameTaken", `Another program has the name ${name}`);
    return new BusName(this.#connection, name);
  }

  /** Calls that wait fail, loops over signals end, and the names and objects of this program are gone. */
  close(): void { this.#connection.close(); }
  [Symbol.dispose](): void { this.close(); }
}

/** A name that this connection has, until it is disposed of or the connection ends. */
export class BusName implements AsyncDisposable {
  readonly name: string;
  readonly #connection: Connection;
  /** @internal */
  constructor(connection: Connection, name: string) {
    this.#connection = connection;
    this.name = name;
  }
  async release(): Promise<void> {
    if (!this.#connection.native.closed()) await this.#connection.ask("ReleaseName", ["s"], [this.name], "u");
  }
  [Symbol.asyncDispose](): Promise<void> { return this.release(); }
}

export class RemoteObject {
  readonly service: string;
  readonly path: string;
  readonly #connection: Connection;
  /** @internal */
  constructor(connection: Connection, service: string, path: string) {
    this.#connection = connection;
    this.service = service;
    this.path = path;
  }
  interface(name: string): RemoteInterface {
    return new RemoteInterface(this.#connection, this.service, this.path, name);
  }
}

/** An interface of an object of a service. */
export class RemoteInterface {
  readonly name: string;
  readonly #connection: Connection;
  readonly #service: string;
  readonly #path: string;
  /** @internal */
  constructor(connection: Connection, service: string, path: string, name: string) {
    this.#connection = connection;
    this.#service = service;
    this.#path = path;
    this.name = name;
  }

  /** A method as a function. Calls are sent in the order in which they are made, and do not wait for each other. */
  method<const D extends MethodDefinition>(name: string, definition: D): Method<D>;
  /** @internal */
  method(...args: Nobody): never;
  method(name: string, definition: MethodDefinition): (...args: unknown[]) => Promise<unknown> {
    const types = definition.arguments.map(single), result = definition.return, noReply = definition.noReply === true;
    const timeout = checkTimeout(definition.timeout);
    typesOf(result);
    return async (...args) => {
      const values = writeAll(types, args, i => i < 0 ? name : `Argument ${i + 1} of ${name}`);
      return resultOf(result, await this.#connection.call(this.#service, this.#path, this.name, name, values, result, noReply, timeout));
    };
  }

  /** The value of a property. */
  get<const S extends string>(name: string, signature: S): Promise<Value<S>>;
  /** @internal */
  get(...args: Nobody): never;
  async get(name: string, signature: string): Promise<unknown> {
    single(signature);
    const args = writeAll(["s", "s"], [this.name, name], () => "Get");
    const [value] = await this.#connection.call(this.#service, this.#path, PROPERTIES, "Get", args, "v");
    const held = (value as Variant).signature;
    if (held !== signature) throw new TypeError(`${this.name}.${name} is "${held}", not "${signature}"`);
    return (value as Variant).value;
  }

  /** Sets a property. */
  set<const S extends string>(name: string, signature: S, value: Input<S>): Promise<void>;
  /** @internal */
  set(...args: Nobody): never;
  async set(name: string, signature: string, value: unknown): Promise<void> {
    const args = writeAll(["s", "s", "v"], [this.name, name, new Variant(single(signature), value)], i => i < 2 ? "Set" : name);
    await this.#connection.call(this.#service, this.#path, PROPERTIES, "Set", args, "");
  }

  /**
   * The signals of a name, each as the tuple of its values. It listens from this call on, and nothing is missed that a later
   * call over the same connection causes. The loop over it ends with `break`, with `signal` (without an error) or when the bus is closed.
   */
  signal<const S extends string>(name: string, signature: S, options?: { readonly signal?: AbortSignal }): Signals<Values<S>>;
  /** @internal */
  signal(...args: Nobody): never;
  signal(name: string, signature: string, options?: { readonly signal?: AbortSignal }): Signals<unknown> {
    typesOf(signature);
    return new Signals(this.#connection, new Subscription(this.#service, this.#path, this.name, name, signature), options?.signal);
  }
}

// ---- Signals

/** What a connection knows of an iterator. It refers to it only while somebody waits for its next signal, so that one nobody uses can be collected. */
class Subscription {
  readonly sender: string;
  readonly path: string;
  readonly interface: string;
  readonly member: string;
  readonly signature: string;
  readonly rule: string;
  /** The sender is a name that can pass from one program to another. */
  readonly named: boolean;
  readonly #values: unknown[] = [];
  readonly #waiting: PromiseWithResolvers<IteratorResult<unknown, undefined>>[] = [];
  #iterator: unknown = undefined;
  ended = false;
  #error: unknown = undefined;
  /** Stops listening to an AbortSignal. */
  detach: (() => void) | undefined = undefined;

  constructor(sender: string, path: string, interface_: string, member: string, signature: string) {
    this.sender = sender;
    this.path = path;
    this.interface = interface_;
    this.member = member;
    this.signature = signature;
    this.named = sender !== BUS && !sender.startsWith(":");
    this.rule = `type='signal',sender=${quoted(sender)},path=${quoted(path)},interface=${quoted(interface_)},member=${quoted(member)}`;
  }

  receive(message: BusMessage): void {
    if (this.ended) return;
    if (message.errorName() !== undefined) return this.end(new DBusError(message.errorName()!, message.string()));
    if (message.signature() !== this.signature) return this.end(new TypeError(`${this.interface}.${this.member} has "${message.signature()}", not "${this.signature}"`));
    const value = readAll(message), next = this.#waiting.shift();
    if (this.#waiting.length === 0) this.#iterator = undefined;
    if (next === undefined) this.#values.push(value);
    else next.resolve({ done: false, value });
  }
  /** What came before is still given out. */
  end(error?: unknown): void {
    if (this.ended) return;
    this.ended = true;
    this.#error = error;
    this.detach?.();
    for (const next of this.#waiting.splice(0)) this.#last(next);
    this.#iterator = undefined;
  }
  /** Nobody wants the rest. */
  cancel(): void {
    this.#values.length = 0;
    this.end();
  }
  #last(next: PromiseWithResolvers<IteratorResult<unknown, undefined>>): void {
    const error = this.#error;
    this.#error = undefined;
    if (error === undefined) next.resolve({ done: true, value: undefined });
    else next.reject(error);
  }
  next(iterator: unknown): Promise<IteratorResult<unknown, undefined>> {
    const next = Promise.withResolvers<IteratorResult<unknown, undefined>>();
    if (this.#values.length > 0) next.resolve({ done: false, value: this.#values.shift() });
    else if (this.ended) this.#last(next);
    else {
      this.#waiting.push(next);
      this.#iterator = iterator;
    }
    return next.promise;
  }
}

/** The signals that arrive, for `for await`. Those that nobody has taken yet are kept. */
export class Signals<T> implements AsyncIterableIterator<T, undefined>, Disposable {
  readonly #connection: Connection;
  readonly #subscription: Subscription;
  /** @internal */
  constructor(connection: Connection, subscription: Subscription, signal?: AbortSignal) {
    this.#connection = connection;
    this.#subscription = subscription;
    if (signal?.aborted === true) {
      subscription.end();
      return;
    }
    connection.subscribe(subscription);
    connection.collected.register(this, subscription, subscription);
    if (signal === undefined) return;
    const abort = (): void => { stop(connection, subscription); };
    signal.addEventListener("abort", abort);
    subscription.detach = () => { signal.removeEventListener("abort", abort); };
  }
  next(): Promise<IteratorResult<T, undefined>> {
    return this.#subscription.next(this) as Promise<IteratorResult<T, undefined>>;
  }
  async return(): Promise<IteratorResult<T, undefined>> {
    this.close();
    return { done: true, value: undefined };
  }
  /** Stops listening and discards any signals that were not taken yet. */
  close(): void { stop(this.#connection, this.#subscription); }
  [Symbol.dispose](): void { this.close(); }
  [Symbol.asyncIterator](): this { return this; }
}
function stop(connection: Connection, subscription: Subscription): void {
  subscription.cancel();
  connection.collected.unregister(subscription);
  connection.unsubscribe(subscription);
}

// ---- Exported objects

/** Signatures by the name of their member. */
export interface Types { readonly [name: string]: string }
export interface ArgumentTypes { readonly [name: string]: readonly string[] }

/** An interface to export: `A` and `R` are the arguments and results of its methods, `P` its properties and `G` its signals. */
export interface ExportDefinition<A extends ArgumentTypes, R extends Types, P extends Types, G extends Types> {
  /** What `call` throws is the answer of the call: a `DBusError` with its name, everything else as `org.freedesktop.DBus.Error.Failed`. */
  readonly methods?: { readonly [K in keyof A]: {
    readonly arguments: A[K];
    call(...args: ExportedArguments<A[K]>): (K extends keyof R ? ExportedResult<R[K]> | Promise<ExportedResult<R[K]>> : never) | TupleHint;
  } } & { readonly [K in keyof R]: { readonly return: R[K] } };
  /** A property with `write` can be set by others; `write` is told the new value. */
  readonly properties?: { readonly [K in keyof P]: { readonly type: P[K]; readonly value: Input<P[K]>; write?(value: Value<P[K]>): void } };
  /** The signature of each signal. */
  readonly signals?: G;
}
/** No value has this type. With it in the type of a result, `return [a, b]` is a tuple and not an array. */
type TupleHint = [never];
export type ExportedArguments<A extends readonly string[]> = { -readonly [K in keyof A]: Value<A[K]> };
export type ExportedResult<S extends string> = Inputs<S> extends [] ? void : Inputs<S> extends [infer T] ? T : Inputs<S>;

interface ExportedMethod { readonly arguments: readonly string[]; readonly return: string; call(...args: unknown[]): unknown }
interface ExportedProperty { readonly type: string; readonly value: unknown; write?(value: unknown): void }
/** An `ExportDefinition` of whatever types. */
interface AnyExport { readonly methods?: { readonly [name: string]: ExportedMethod }; readonly properties?: { readonly [name: string]: ExportedProperty }; readonly signals?: Types }

/** An object of this program on the bus: the types of its properties, and the tuples of its signals. */
export class Exported<P extends { readonly [name: string]: unknown }, G extends { readonly [name: string]: unknown[] }> implements Disposable {
  readonly path: string;
  readonly interface: string;
  /** Resolves when the object is not there any more, also when the bus ended the connection. */
  readonly closed: Promise<void>;
  readonly #connection: Connection;
  readonly #signals: Types;
  readonly #properties: { readonly [name: string]: ExportedProperty };
  readonly #key: string;

  /** @internal */
  constructor(
    connection: Connection, path: string, interface_: string, methods: { readonly [name: string]: ExportedMethod },
    properties: { readonly [name: string]: ExportedProperty }, signals: Types,
  ) {
    this.#connection = connection;
    this.path = path;
    this.interface = interface_;
    this.#key = path + " " + interface_;
    this.#signals = signals;
    this.#properties = properties;
    const closed = Promise.withResolvers<void>();
    this.closed = closed.promise;
    connection.serve(this.#key, path, interface_,
      Object.keys(methods).flatMap(name => [name, methods[name]!.arguments.map(single).join(""), methods[name]!.return]),
      Object.keys(properties).flatMap(name => [name, properties[name]!.type, properties[name]!.write === undefined ? "r" : "rw"]),
      Object.keys(signals).flatMap(name => [name, signals[name]!]),
      { methods, properties, end: closed.resolve });
    try {
      for (const name of Object.keys(properties)) this.#set(name, properties[name]!.value, false);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  #set(name: string, value: unknown, announce: boolean): void {
    const property = this.#properties[name];
    if (property === undefined) throw new TypeError(`${this.interface} has no property ${name}`);
    this.#connection.serving(this.#key).setProperty(this.path, this.interface, name, writeAll([property.type], [value], () => name), announce);
  }
  /** Changes a property and announces it with `PropertiesChanged`. */
  set<K extends keyof P & string>(name: K, value: P[K]): void;
  /** @internal */
  set(...args: Nobody): never;
  set(name: string, value: unknown): void {
    this.#set(name, value, true);
  }
  /** Sends a signal. */
  emit<K extends keyof G & string>(name: K, ...values: G[K]): void;
  /** @internal */
  emit(...args: Nobody): never;
  emit(name: string, ...values: unknown[]): void {
    const signature = this.#signals[name];
    if (signature === undefined) throw new TypeError(`${this.interface} has no signal ${name}`);
    this.#connection.serving(this.#key).emit(this.path, this.interface, name, writeAll(typesOf(signature), values, i => i < 0 ? name : `Value ${i + 1} of ${name}`));
  }
  /** Withdraws the object from the bus. */
  close(): void { this.#connection.withdraw(this.#key, this.path, this.interface); }
  [Symbol.dispose](): void { this.close(); }
}

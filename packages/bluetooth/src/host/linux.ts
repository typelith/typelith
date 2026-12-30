// BlueZ associates the discovery filter with the caller. Only one scan may own it at a time.
import { ownBytes, PlatformError, type Bytes, type Feed } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { DBusTransport, dbusServiceAbsent, dbusErrorName, platformCode, fds } from "@typelith/bindgen-dbus";
import type { BleConnection, Characteristic, Device } from "../contract.d.ts";
import { Adapter1, Device1, GattCharacteristic1, ObjectManager, installTransport, type DBusValue } from "../gen/linux.gen.js";
import { DBUS_MEMBERS } from "../gen/linux.dbus.gen.js";
import { GATT_TIMEOUT_MS } from "../gatt.js";
import { uuid } from "../uuid.js";

const transport = new DBusTransport(DBUS_MEMBERS);
installTransport(transport);
const system = { kind: "system" } as const;
const bluez = "org.bluez";
/** The connected paths; no connection while one is being made. */
const active = new Map<string, Connection | undefined>();
const scans = new Set<string>();
type Props = ReadonlyMap<string, DBusValue>;
type Interfaces = ReadonlyMap<string, Props>;

function failure(error: unknown): PlatformError {
  if (error instanceof PlatformError && error.code !== "INTERNAL") return error;
  if (dbusServiceAbsent(error)) return new PlatformError("UNSUPPORTED_OS", error);
  const name = dbusErrorName(error);
  if (name === "org.bluez.Error.NotReady") return new PlatformError("HARDWARE_UNAVAILABLE", error);
  if (name === "org.bluez.Error.NotAuthorized" || platformCode(error) === "PERMISSION_DENIED") return new PlatformError("PERMISSION_DENIED", error);
  return new PlatformError("INTERNAL", error);
}

function strings(v?: DBusValue): string[] {
  return v?.kind === "array" ? v.items.flatMap(item => item.kind === "string" ? [item.value] : []) : [];
}

class Connection implements BleConnection {
  private readonly device: Device1;
  private readonly path: string;
  private tail = Promise.resolve();
  private readonly writes = new Map<string, { fd: number; mtu: number }>();
  private closing?: Promise<void>;

  private readonly epoch = new AbortController();
  constructor(device: Device1, path: string) {
    this.device = device;
    this.path = path;
  }
  private async retire() {
    this.epoch.abort(new PlatformError("HARDWARE_UNAVAILABLE"));
    try {
      for (const channel of this.writes.values()) fds.close(channel.fd);
      this.writes.clear();
      await this.device.disconnect();
    }
    catch (error) { throw failure(error); }
    finally { active.delete(this.path); await this.device.close(); }
  }
  close(): Promise<void> { return this.closing ??= this.retire(); }
  [Symbol.asyncDispose]() { return this.close(); }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.tail.then(async () => {
      if (this.closing) throw new PlatformError("HARDWARE_UNAVAILABLE");
      const signal = this.epoch.signal;
      const stopped = Promise.withResolvers<never>();
      const abort = () => stopped.reject(signal.reason);
      signal.addEventListener("abort", abort);
      const timer = setTimeout(() => { void this.close().catch(() => {}); }, GATT_TIMEOUT_MS);
      try { return await Promise.race([operation(), stopped.promise]); }
      catch (error) {
        // An ambiguous transport failure retires this epoch before another operation can start. An error BlueZ names is that request's alone.
        const name = dbusErrorName(error);
        const ambiguous = name === undefined ? !(error instanceof PlatformError) : name === "org.bluez.Error.NotConnected" || name === "org.freedesktop.DBus.Error.NoReply";
        if (ambiguous) await this.close().catch(() => {});
        throw failure(error);
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      }
    });
    this.tail = pending.then(() => {}, () => {});
    return pending;
  }
  private async find(key: Characteristic) {
    const manager = ObjectManager.proxy(system, bluez, "/");
    const objects = await manager.getManagedObjects().finally(() => manager.close());
    this.epoch.signal.throwIfAborted();
    for (const [path, interfaces] of objects) {
      const props = interfaces.get("org.bluez.GattCharacteristic1");
      const id = props?.get("UUID");
      const parent = props?.get("Service");
      if (id?.kind !== "string" || uuid(id.value) !== uuid(key.characteristic) || parent?.kind !== "objectPath") continue;
      const service = objects.get(parent.value)?.get("org.bluez.GattService1");
      const owner = service?.get("Device");
      const sid = service?.get("UUID");
      if (owner?.kind === "objectPath" && owner.value === this.path && sid?.kind === "string" && uuid(sid.value) === uuid(key.service)) {
        // an acquired channel writes without response: only for a characteristic that has no other write
        return { path, proxy: GattCharacteristic1.proxy(system, bluez, path), canAcquire: props?.has("WriteAcquired") && !strings(props.get("Flags")).includes("write") };
      }
    }
    throw new PlatformError("HARDWARE_UNAVAILABLE");
  }
  read(key: Characteristic): Promise<Bytes> {
    return this.enqueue(async () => {
      const { proxy } = await this.find(key);
      try { return ownBytes(await proxy.readValue(new Map())); }
      finally { await proxy.close(); }
    });
  }
  write(key: Characteristic, bytes: Uint8Array): Promise<void> {
    return this.enqueue(async () => {
      const { path, proxy, canAcquire } = await this.find(key);
      try {
        let channel = this.writes.get(path);
        if (!channel) {
          if (!canAcquire) return await proxy.writeValue(bytes, new Map());
          channel = await proxy.acquireWrite(new Map());
          if (this.epoch.signal.aborted) {
            fds.close(channel.fd);
            throw this.epoch.signal.reason;
          }
          this.writes.set(path, channel);
        }
        if (bytes.length > channel.mtu - 3) throw new PlatformError("TOO_LARGE");
        await fds.write(channel.fd, bytes);
      } finally { await proxy.close(); }
    });
  }
}

/** A device that dropped its link says so in a property: the connection that is left over makes way. */
async function dropped(path: string): Promise<boolean> {
  const manager = ObjectManager.proxy(system, bluez, "/");
  const objects = await manager.getManagedObjects().finally(() => manager.close());
  const connected = objects.get(path)?.get("org.bluez.Device1")?.get("Connected");
  return connected?.kind === "bool" && !connected.value;
}

async function connect(path: string): Promise<BleConnection> {
  const old = active.get(path);
  if (old !== undefined && await dropped(path)) await old.close().catch(() => {});
  if (active.has(path)) throw new PlatformError("SYSTEM_POLICY");
  const device = Device1.proxy(system, bluez, path);
  active.set(path, undefined);
  try {
    await device.connect();
    const connection = new Connection(device, path);
    active.set(path, connection);
    return connection;
  } catch (error) {
    active.delete(path);
    await device.close();
    throw failure(error);
  }
}

export async function scan(options: { services?: readonly string[]; timeoutMs?: number } = {}): Promise<Feed<Device>> {
  const services = options.services?.map(uuid) ?? [];
  const timeout = options.timeoutMs ?? 10000;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) throw new PlatformError("UNSUPPORTED_OPTION");
  if (scans.has(bluez)) throw new PlatformError("SYSTEM_POLICY");
  scans.add(bluez);
  let cleanup: (() => Promise<void>) | undefined;
  try {
    const manager = ObjectManager.proxy(system, bluez, "/");
    cleanup = () => manager.close();
    const objects = await manager.getManagedObjects();
    const entry = Array.from(objects).find(([, interfaces]) => {
      const powered = interfaces.get("org.bluez.Adapter1")?.get("Powered");
      return powered?.kind === "bool" && powered.value;
    });
    if (!entry) throw new PlatformError("HARDWARE_UNAVAILABLE");
    const adapter = Adapter1.proxy(system, bluez, entry[0]);
    cleanup = async () => { await adapter.close(); await manager.close(); };
    const filter = new Map<string, DBusValue>([["Transport", { kind: "string", value: "le" }]]);
    if (services.length) filter.set("UUIDs", { kind: "array", signature: "s", items: services.map(value => ({ kind: "string", value })) });
    await adapter.setDiscoveryFilter(filter);
    const seen = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let match: { close(): Promise<void> } | undefined;
    const feed = queuedFeed<Device>(async () => {
      clearTimeout(timer);
      try { await adapter.stopDiscovery(); }
      catch (error) { throw failure(error); }
      finally {
        scans.delete(bluez);
        await match?.close();
        await cleanup?.();
      }
    }, { discardOnClose: true });
    function add(path: string, interfaces: Interfaces) {
      const props = interfaces.get("org.bluez.Device1");
      const owner = props?.get("Adapter");
      if (!props || owner?.kind !== "objectPath" || owner.value !== entry![0] || seen.has(path)) return;
      if (services.length && !strings(props.get("UUIDs")).some(s => services.includes(uuid(s)))) return;
      const name = props.get("Name");
      seen.add(path);
      feed.push({ id: path, name: name?.kind === "string" ? name.value : null, connect: () => connect(path) });
    }
    match = await manager.onInterfacesAdded(add);
    try { await adapter.startDiscovery(); }
    catch (error) { await match.close(); throw error; }
    for (const [path, interfaces] of objects) add(path, interfaces);
    timer = setTimeout(() => { void feed.close().catch(() => {}); }, timeout);
    return feed;
  } catch (error) {
    scans.delete(bluez);
    await cleanup?.();
    throw failure(error);
  }
}

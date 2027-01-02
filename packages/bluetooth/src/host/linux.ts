// BlueZ associates the discovery filter with the caller. Only one scan may own it at a time.
import { dbus } from "lith:ffi";
import { ownBytes, PlatformError, type Bytes, type Feed } from "@lapisui/capability-types";
import { queued } from "@lapisui/capability-types/feed";
import { listen, systemBus } from "@typelith/bindgen-dbus/bus";
import { UNKNOWN_IS_FAULT, busError, dbusErrorName } from "@typelith/bindgen-dbus/errors";
import type { BleConnection, Characteristic, Device } from "../contract.d.ts";
import { Adapter1, Device1, GattCharacteristic1, ObjectManager } from "../gen/linux.gen.js";
import { GATT_TIMEOUT_MS } from "../gatt.js";
import { uuid } from "../uuid.js";

const bluez = "org.bluez";
/** The connected paths; no connection while one is being made. */
const active = new Map<string, Connection | undefined>();
const scans = new Set<string>();
type Props = ReadonlyMap<string, dbus.Variant>;
type Interfaces = ReadonlyMap<string, Props>;

const ERRORS = {
  "org.bluez.Error.NotReady": "HARDWARE_UNAVAILABLE",
  "org.bluez.Error.NotAuthorized": "PERMISSION_DENIED",
  ...UNKNOWN_IS_FAULT,
} as const;
const failure = (error: unknown): PlatformError => busError(error, ERRORS);

const strings = (v?: dbus.Variant): string[] => v?.signature === "as" ? v.get("as") : [];
const stringOf = (v?: dbus.Variant): string | null => v?.signature === "s" ? v.get("s") : null;
const pathOf = (v?: dbus.Variant): string | null => v?.signature === "o" ? v.get("o") : null;
const boolOf = (v?: dbus.Variant): boolean => v?.signature === "b" && v.get("b");

class Connection implements BleConnection {
  private readonly bus: dbus.Bus;
  private readonly device: Device1;
  private readonly path: string;
  private tail = Promise.resolve();
  private readonly writes = new Map<string, { fd: dbus.FileDescriptor; mtu: number }>();
  private closing?: Promise<void>;

  private readonly epoch = new AbortController();
  constructor(bus: dbus.Bus, device: Device1, path: string) {
    this.bus = bus;
    this.device = device;
    this.path = path;
  }
  private async retire() {
    this.epoch.abort(new PlatformError("HARDWARE_UNAVAILABLE"));
    try {
      for (const channel of this.writes.values()) channel.fd.close();
      this.writes.clear();
      await this.device.disconnect();
    }
    catch (error) { throw failure(error); }
    finally { active.delete(this.path); }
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
        const ambiguous = name === null ? !(error instanceof PlatformError) : name === "org.bluez.Error.NotConnected" || name === "org.freedesktop.DBus.Error.NoReply";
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
    const objects = await new ObjectManager(this.bus, bluez, "/").getManagedObjects();
    this.epoch.signal.throwIfAborted();
    for (const [path, interfaces] of objects) {
      const props = interfaces.get("org.bluez.GattCharacteristic1");
      const id = stringOf(props?.get("UUID"));
      const parent = pathOf(props?.get("Service"));
      if (id === null || uuid(id) !== uuid(key.characteristic) || parent === null) continue;
      const service = objects.get(parent)?.get("org.bluez.GattService1");
      const owner = pathOf(service?.get("Device"));
      const sid = stringOf(service?.get("UUID"));
      if (owner === this.path && sid !== null && uuid(sid) === uuid(key.service)) {
        // an acquired channel writes without response: only for a characteristic that has no other write
        return { path, proxy: new GattCharacteristic1(this.bus, bluez, path), canAcquire: props?.has("WriteAcquired") && !strings(props.get("Flags")).includes("write") };
      }
    }
    throw new PlatformError("HARDWARE_UNAVAILABLE");
  }
  read(key: Characteristic): Promise<Bytes> {
    return this.enqueue(async () => {
      const { proxy } = await this.find(key);
      return ownBytes(await proxy.readValue(new Map()));
    });
  }
  write(key: Characteristic, bytes: Uint8Array): Promise<void> {
    return this.enqueue(async () => {
      const { path, proxy, canAcquire } = await this.find(key);
      let channel = this.writes.get(path);
      if (!channel) {
        if (!canAcquire) return await proxy.writeValue(bytes, new Map());
        const [fd, mtu] = await proxy.acquireWrite(new Map());
        if (this.epoch.signal.aborted) {
          fd.close();
          throw this.epoch.signal.reason;
        }
        channel = { fd, mtu };
        this.writes.set(path, channel);
      }
      if (bytes.length > channel.mtu - 3) throw new PlatformError("TOO_LARGE");
      await channel.fd.write(bytes);
    });
  }
}

/** A device that dropped its link says so in a property: the connection that is left over makes way. */
async function dropped(bus: dbus.Bus, path: string): Promise<boolean> {
  const objects = await new ObjectManager(bus, bluez, "/").getManagedObjects();
  const connected = objects.get(path)?.get("org.bluez.Device1")?.get("Connected");
  return connected?.signature === "b" && !connected.get("b");
}

async function connect(path: string): Promise<BleConnection> {
  const bus = await systemBus();
  const old = active.get(path);
  if (old !== undefined && await dropped(bus, path)) await old.close().catch(() => {});
  if (active.has(path)) throw new PlatformError("SYSTEM_POLICY");
  const device = new Device1(bus, bluez, path);
  active.set(path, undefined);
  try {
    await device.connect();
    const connection = new Connection(bus, device, path);
    active.set(path, connection);
    return connection;
  } catch (error) {
    active.delete(path);
    throw failure(error);
  }
}

export function scan(options: { services?: readonly string[]; timeoutMs?: number; signal?: AbortSignal } = {}): Feed<Device> {
  return queued<Device>(async (emit, signal, end) => {
    const services = options.services?.map(uuid) ?? [];
    const timeout = options.timeoutMs ?? 10000;
    if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) throw new PlatformError("UNSUPPORTED_OPTION");
    if (scans.has(bluez)) throw new PlatformError("SYSTEM_POLICY");
    scans.add(bluez);
    let added: dbus.Signals<[string, Map<string, Map<string, dbus.Variant>>]> | undefined;
    let adapter: Adapter1 | undefined;
    let discovering = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const bus = await systemBus();
      if (signal.aborted) return;
      const manager = new ObjectManager(bus, bluez, "/");
      const objects = await manager.getManagedObjects();
      if (signal.aborted) return;
      const entry = Array.from(objects).find(([, interfaces]) => boolOf(interfaces.get("org.bluez.Adapter1")?.get("Powered")));
      if (!entry) throw new PlatformError("HARDWARE_UNAVAILABLE");
      adapter = new Adapter1(bus, bluez, entry[0]);
      const filter = new Map<string, dbus.Variant>([["Transport", dbus.variant("s", "le")]]);
      if (services.length) filter.set("UUIDs", dbus.variant("as", services));
      await adapter.setDiscoveryFilter(filter);
      if (signal.aborted) return;
      const seen = new Set<string>();
      function add(path: string, interfaces: Interfaces) {
        const props = interfaces.get("org.bluez.Device1");
        if (!props || pathOf(props.get("Adapter")) !== entry![0] || seen.has(path)) return;
        if (services.length && !strings(props.get("UUIDs")).some(s => services.includes(uuid(s)))) return;
        seen.add(path);
        emit({ id: path, name: stringOf(props.get("Name")), connect: () => connect(path) });
      }
      added = manager.onInterfacesAdded({ signal });
      await adapter.startDiscovery();
      discovering = true;
      if (signal.aborted) return;
      for (const [path, interfaces] of objects) add(path, interfaces);
      timer = setTimeout(end, timeout);
      await listen(added, ([path, interfaces]) => add(path, interfaces));
    } catch (error) {
      throw failure(error);
    } finally {
      clearTimeout(timer);
      if (added !== undefined) added[Symbol.dispose]();
      try { if (discovering && adapter !== undefined) await adapter.stopDiscovery(); }
      catch (error) { throw failure(error); }
      finally { scans.delete(bluez); }
    }
  }, options.signal, { discardOnClose: true });
}

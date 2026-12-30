// macOS @lapisui/bluetooth: CoreBluetooth through `lith bindgen swift` (../gen/macos.gen.ts, bindgen/darwin/gen-swift.sh)
// and @typelith/bindgen-darwin. The first scan() makes the central manager, which is when the system asks the user. A peripheral
// belongs to the manager that found it, so there is one; its delegate is there only while a scan or a connection is,
// which is what lets the program end. A write asks for a response.
import type { BleConnection, Characteristic, Device, scan as Scan } from "../contract.d.ts";
import { ownBytes, PlatformError, type Bytes, type Feed } from "@lapisui/capability-types";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { execPath } from "lith:process";
import { swiftTransport } from "@typelith/bindgen-darwin";
import * as CB from "../gen/macos.gen.js";
import { GATT_TIMEOUT_MS } from "../gatt.js";
import { uuid } from "../uuid.js";
import { GattEpochQueue } from "./android-map.js";

interface Link {
  readonly queue: GattEpochQueue;
  connected(error: PlatformError | undefined): void;
}

let installed = false;
let manager: CB.CBCentralManager | undefined;
let delegate: CB.Lith_CBCentralManagerDelegate | undefined;
let users = 0;
let found: ((peripheral: CB.CBPeripheral) => void) | undefined;
const stateWaiters: Array<() => void> = [];
const links = new Map<string, Link>();

function full(id: CB.CBUUID): string {
  const text = uuid(id.uuidString());
  void id.close();
  return text;
}

function lost(id: string, why: string): void {
  const link = links.get(id);
  link?.connected(new PlatformError("HARDWARE_UNAVAILABLE", why));
  link?.queue.poison(why);
}

/** The manager, listened to, for one more scan or connection; `release` gives it back. */
async function acquire(): Promise<CB.CBCentralManager> {
  users++;
  try {
    manager ??= await CB.CBCentralManager.init();
    if (delegate === undefined) {
      delegate = CB.Lith_CBCentralManagerDelegate.init(
        async from => { await from.close(); for (const wake of stateWaiters.splice(0)) wake(); },
        async (from, peripheral) => { await from.close(); if (found) found(peripheral); else await peripheral.close(); },
        async (from, peripheral) => { await from.close(); links.get(peripheral.identifier())?.connected(undefined); await peripheral.close(); },
        async (from, peripheral, error) => { await from.close(); lost(peripheral.identifier(), `did not connect: ${error ?? ""}`); await peripheral.close(); },
        async (from, peripheral, error) => { await from.close(); lost(peripheral.identifier(), `disconnected: ${error ?? ""}`); await peripheral.close(); });
      await manager.setDelegate(delegate);
    }
    // `unknown` and `resetting` pass: the delegate is told when they do
    for (;;) {
      const state = manager.state().kind;
      if (state === "poweredOn") return manager;
      if (state === "unauthorized") throw new PlatformError("PERMISSION_DENIED");
      if (state === "poweredOff" || state === "unsupported") throw new PlatformError("HARDWARE_UNAVAILABLE", `Bluetooth is ${state}`);
      await new Promise<void>(resolve => { stateWaiters.push(resolve); });
    }
  } catch (error) {
    await release();
    throw error;
  }
}

async function release(): Promise<void> {
  if (--users > 0 || delegate === undefined) return;
  const gone = delegate;
  delegate = undefined;
  await manager?.setDelegate(undefined);
  await gone.close();
}

function ready(): void {
  // the system attributes a program outside a bundle to whoever started it, and ends one that gives no reason
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "Bluetooth needs an application bundle");
  if (!installed) { CB.installTransport(swiftTransport("CoreBluetooth")); installed = true; }
  const granted = CB.CBCentralManager.authorization().kind;
  if (granted === "denied") throw new PlatformError("PERMISSION_DENIED");
  if (granted === "restricted") throw new PlatformError("PERMISSION_RESTRICTED");
}

async function connect(peripheral: CB.CBPeripheral): Promise<BleConnection> {
  ready();
  const id = peripheral.identifier();
  const central = await acquire();
  // looked at after the wait, and taken (links.set below) before the next one: two calls cannot both pass
  if (links.has(id)) {
    await release();
    throw new PlatformError("UNSUPPORTED_OPTION", "the device is already connected");
  }
  const characteristics = new Map<string, CB.CBCharacteristic>();
  let settle = (_error: PlatformError | undefined): void => {};
  const connected = new Promise<PlatformError | undefined>(resolve => { settle = resolve; });
  let undiscovered = 0;
  let closing: Promise<void> | undefined;
  const queue = new GattEpochQueue(GATT_TIMEOUT_MS, () => { void close(); });
  const fail = (error: string | undefined): PlatformError | undefined => error === undefined ? undefined : new PlatformError("INTERNAL", error);
  const events = CB.Lith_CBPeripheralDelegate.init(
    async (from, error) => {
      const services = from.services() ?? [];
      undiscovered = services.length;
      if (error !== undefined || undiscovered === 0) queue.complete(undefined, fail(error));
      else for (const service of services) from.discoverCharacteristics(undefined, service);
      for (const service of services) await service.close();
      await from.close();
    },
    async (from, service, error) => {
      const serviceId = full(service.uuid());
      for (const c of service.characteristics() ?? []) characteristics.set(`${serviceId}/${full(c.uuid())}`, c);
      await service.close();
      await from.close();
      if (error !== undefined || --undiscovered === 0) queue.complete(undefined, fail(error));
    },
    async (from, c, error) => {
      const value = c.value();
      queue.complete(value === undefined ? new Uint8Array(0) : ownBytes(value), fail(error));
      await c.close();
      await from.close();
    },
    async (from, c, error) => { queue.complete(undefined, fail(error)); await c.close(); await from.close(); });
  const close = (): Promise<void> => closing ??= (async () => {
    queue.poison("BLE connection closed");
    links.delete(id);
    await central.cancelPeripheralConnection(peripheral);
    peripheral.setDelegate(undefined);
    for (const c of characteristics.values()) await c.close();
    await events.close();
    await release();
  })();
  links.set(id, { queue, connected: error => settle(error) });
  const timer = setTimeout(() => settle(new PlatformError("HARDWARE_UNAVAILABLE", "did not connect in time")), GATT_TIMEOUT_MS);
  try {
    peripheral.setDelegate(events);
    await central.connect(peripheral);
    const error = await connected;
    if (error !== undefined) throw error;
    await queue.enqueue<void>(() => { peripheral.discoverServices(undefined); return undefined; });
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timer);
  }

  const find = (key: Characteristic): CB.CBCharacteristic | string =>
    characteristics.get(`${uuid(key.service)}/${uuid(key.characteristic)}`) ?? "the device has no such characteristic";
  return {
    read: key => queue.enqueue<Bytes>(() => {
      const c = find(key);
      if (typeof c === "string") return c;
      peripheral.readValue(c);
      return undefined;
    }),
    write: (key, bytes) => queue.enqueue<void>(() => {
      const c = find(key);
      if (typeof c === "string") return c;
      peripheral.writeValueForType(bytes, c, { kind: "withResponse" });
      return undefined;
    }),
    close,
    [Symbol.asyncDispose]: close,
  };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const scan: typeof Scan = async options => {
  ready();
  // the framework raises on a UUID it cannot read, and the process ends
  const wanted = (options?.services ?? []).map(uuid);
  for (const service of wanted) if (!UUID.test(service)) throw new PlatformError("UNSUPPORTED_OPTION", `not a Bluetooth UUID: ${service}`);
  if (found !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "a scan is already running");
  const seen = new Set<string>();
  const feed = queuedFeed<Device>(async () => {
    clearTimeout(timer);
    found = undefined;
    await manager?.stopScan();
    await release();
  });
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  found = peripheral => {
    const id = peripheral.identifier();
    if (seen.has(id)) { void peripheral.close(); return; }
    seen.add(id);
    // the handle stays with the device: connect() needs this very object
    feed.push({ id, name: peripheral.name() ?? null, connect: () => connect(peripheral) });
  };
  let central: CB.CBCentralManager;
  try {
    central = await acquire();
  } catch (error) {
    found = undefined;
    throw error;
  }
  try {
    const services = wanted.map(service => CB.CBUUID.initString(service));
    await central.scanForPeripherals(services.length === 0 ? undefined : services);
    for (const service of services) await service.close();
  } catch (error) {
    // gives the manager back, or the program never ends
    await feed.close();
    throw error;
  }
  const timeout = options?.timeoutMs;
  if (timeout !== undefined && timeout > 0) timer = setTimeout(() => { void feed.close(); }, timeout);
  return feed;
};
scan satisfies typeof Scan;

// macOS @lapisui/bluetooth: CoreBluetooth through `lith bindgen objc --ffi` (../gen/macos.gen.ts, bindgen/darwin/gen-objc.sh).
// The first scan() makes the central manager, which is when the system asks the user. A peripheral belongs to the manager
// that found it, so there is one; its delegate is there only while a scan or a connection is, which is what lets the
// program end. A write asks for a response.
import type { BleConnection, Characteristic, Device, scan as Scan } from "../contract.d.ts";
import { ownBytes, PlatformError, type Bytes, type Feed } from "@lapisui/capability-types";
import { aborted, queued } from "@lapisui/capability-types/feed";
import { objcError } from "@lapisui/capability-types/objc";
import type { objc } from "lith:ffi";
import { execPath } from "lith:process";
import * as CB from "../gen/macos.gen.js";
import { GATT_TIMEOUT_MS } from "../gatt.js";
import { uuid } from "../uuid.js";
import { GattEpochQueue } from "./android-map.js";

interface Link {
  readonly queue: GattEpochQueue;
  connected(error: PlatformError | undefined): void;
}

let manager: CB.CBCentralManager | undefined;
let delegate: objc.Implementation<"id<CBCentralManagerDelegate>"> | undefined;
let users = 0;
let found: ((peripheral: CB.CBPeripheral) => void) | undefined;
const stateWaiters: Array<() => void> = [];
const links = new Map<string, Link>();

function idOf(peripheral: CB.CBPeripheral): string {
  using id = peripheral.identifier;
  return id.UUIDString;
}

function full(id: CB.CBUUID): string {
  using u = id;
  return uuid(u.UUIDString);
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
      delegate = CB.implementCBCentralManagerDelegate({
        centralManagerDidUpdateState(from) {
          from.close();
          for (const wake of stateWaiters.splice(0)) wake();
        },
        centralManagerDidDiscoverPeripheralAdvertisementDataRSSI(from, peripheral, advertisementData) {
          from.close();
          for (const v of advertisementData.values()) v.close();
          if (found) found(peripheral);
          else peripheral.close();
        },
        centralManagerDidConnectPeripheral(from, peripheral) {
          from.close();
          using p = peripheral;
          links.get(idOf(p))?.connected(undefined);
        },
        centralManagerDidFailToConnectPeripheralError(from, peripheral, error) {
          from.close();
          using p = peripheral;
          lost(idOf(p), `did not connect: ${error?.message ?? ""}`);
        },
        centralManagerDidDisconnectPeripheralError(from, peripheral, error) {
          from.close();
          using p = peripheral;
          lost(idOf(p), `disconnected: ${error?.message ?? ""}`);
        },
      }).ref();
      await manager.setDelegate(delegate);
    }
    // `unknown` and `resetting` pass: the delegate is told when they do
    for (;;) {
      const state = await manager.getState();
      if (state === CB.CBManagerStatePoweredOn) return manager;
      if (state === CB.CBManagerStateUnauthorized) throw new PlatformError("PERMISSION_DENIED");
      if (state === CB.CBManagerStatePoweredOff) throw new PlatformError("HARDWARE_UNAVAILABLE", "Bluetooth is poweredOff");
      if (state === CB.CBManagerStateUnsupported) throw new PlatformError("HARDWARE_UNAVAILABLE", "Bluetooth is unsupported");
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
  await manager?.setDelegate(null);
  gone.close();
}

async function ready(): Promise<void> {
  // the system attributes a program outside a bundle to whoever started it, and ends one that gives no reason
  if (!execPath.includes(".app/Contents/MacOS/")) throw new PlatformError("BUNDLE_REQUIRED", "Bluetooth needs an application bundle");
  const granted = await CB.CBCentralManager.getAuthorization();
  if (granted === CB.CBManagerAuthorizationDenied) throw new PlatformError("PERMISSION_DENIED");
  if (granted === CB.CBManagerAuthorizationRestricted) throw new PlatformError("PERMISSION_RESTRICTED");
}

async function connect(peripheral: CB.CBPeripheral): Promise<BleConnection> {
  await ready();
  const id = idOf(peripheral);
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
  const fail = (error: objc.ObjcError | null): PlatformError | undefined => error === null ? undefined : objcError(error);
  const events = CB.implementCBPeripheralDelegate({
    peripheralDidDiscoverServices(from, error) {
      using p = from;
      const services = p.services ?? [];
      undiscovered = services.length;
      if (error !== null || undiscovered === 0) queue.complete(undefined, fail(error));
      else for (const service of services) p.discoverCharacteristicsForService(null, service);
      for (const service of services) service.close();
    },
    peripheralDidDiscoverCharacteristicsForServiceError(from, service, error) {
      from.close();
      using s = service;
      const serviceId = full(s.UUID);
      for (const c of s.characteristics ?? []) characteristics.set(`${serviceId}/${full(c.UUID)}`, c);
      if (error !== null || --undiscovered === 0) queue.complete(undefined, fail(error));
    },
    peripheralDidUpdateValueForCharacteristicError(from, c, error) {
      from.close();
      using ch = c;
      const value = ch.value;
      queue.complete(value === null ? new Uint8Array(0) : ownBytes(value), fail(error));
    },
    peripheralDidWriteValueForCharacteristicError(from, c, error) {
      from.close();
      c.close();
      queue.complete(undefined, fail(error));
    },
  }).ref();
  const close = (): Promise<void> => closing ??= (async () => {
    queue.poison("BLE connection closed");
    links.delete(id);
    await central.cancelPeripheralConnection(peripheral);
    peripheral.delegate = null;
    for (const c of characteristics.values()) c.close();
    events.close();
    await release();
  })();
  links.set(id, { queue, connected: error => settle(error) });
  const timer = setTimeout(() => settle(new PlatformError("HARDWARE_UNAVAILABLE", "did not connect in time")), GATT_TIMEOUT_MS);
  try {
    peripheral.delegate = events;
    await central.connectPeripheralOptions(peripheral, null);
    const error = await connected;
    if (error !== undefined) throw error;
    await queue.enqueue<void>(() => { peripheral.discoverServices(null); return undefined; });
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
      peripheral.readValueForCharacteristic(c);
      return undefined;
    }),
    write: (key, bytes) => queue.enqueue<void>(() => {
      const c = find(key);
      if (typeof c === "string") return c;
      peripheral.writeValueForCharacteristicType(bytes, c, CB.CBCharacteristicWriteWithResponse);
      return undefined;
    }),
    close,
    [Symbol.asyncDispose]: close,
  };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export const scan: typeof Scan = options => queued<Device>(async (emit, signal, end) => {
  await ready();
  if (signal.aborted) return;
  // the framework raises on a UUID it cannot read, and the process ends
  const wanted = (options?.services ?? []).map(uuid);
  for (const service of wanted) if (!UUID.test(service)) throw new PlatformError("UNSUPPORTED_OPTION", `not a Bluetooth UUID: ${service}`);
  if (found !== undefined) throw new PlatformError("UNSUPPORTED_OPTION", "a scan is already running");
  const seen = new Set<string>();
  let acquired = false;
  let scanning = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  found = peripheral => {
    const id = idOf(peripheral);
    if (seen.has(id)) { peripheral.close(); return; }
    seen.add(id);
    // the handle stays with the device: connect() needs this very object
    emit({ id, name: peripheral.name, connect: () => connect(peripheral) });
  };
  try {
    const central = await acquire();
    acquired = true;
    if (signal.aborted) return;
    const services = wanted.map(service => CB.CBUUID.UUIDWithString(service));
    try {
      await central.scanForPeripheralsWithServicesOptions(services.length === 0 ? null : services, null);
      scanning = true;
    } finally {
      for (const service of services) service.close();
    }
    if (signal.aborted) return;
    const timeout = options?.timeoutMs;
    if (timeout !== undefined && timeout > 0) timer = setTimeout(end, timeout);
    await aborted(signal);
  } finally {
    clearTimeout(timer);
    found = undefined;
    if (scanning) await manager?.stopScan();
    if (acquired) await release();
  }
}, options?.signal);
scan satisfies typeof Scan;

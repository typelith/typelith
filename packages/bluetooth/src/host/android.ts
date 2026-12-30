// Android: @lapisui/bluetooth over framework BluetoothManager / BluetoothLeScanner / BluetoothGatt via LapisBluetooth.
// Implements per-connection-epoch serialized GATT command queue with timeout poisoning and forced gatt.close().
import type * as Contract from "../contract.d.ts";
import { ownBytes, PlatformError, type Bytes, type PlatformErrorCode } from "@lapisui/capability-types";
import { ensurePermissions } from "@typelith/bindgen-android/resources";
import { queuedFeed } from "@lapisui/capability-types/feed";
import { Build_VERSION, LapisBluetooth, LapisHost, type Context } from "../gen/android.gen.js";
import { GATT_TIMEOUT_MS } from "../gatt.js";
import { applicationContext } from "./android-bridge.js";
import { uuid } from "../uuid.js";
import { GattEpochQueue } from "./android-map.js";

const BLUETOOTH_SCAN = "android.permission.BLUETOOTH_SCAN";
const BLUETOOTH_CONNECT = "android.permission.BLUETOOTH_CONNECT";
const ACCESS_FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION";

function toError(code: string | undefined, message: string | undefined): PlatformError {
  const c: PlatformErrorCode = code === "PERMISSION_DENIED" || code === "HARDWARE_UNAVAILABLE" || code === "UNSUPPORTED_OS"
    || code === "UNSUPPORTED_OPTION" ? code : "INTERNAL";
  return new PlatformError(c, message ?? code);
}

const request = (names: readonly string[], done: () => void): boolean => LapisHost.requestRuntimePermissions(names, done);

/** From API 31 one dialog ("Nearby devices") covers both permissions; before, a scan needs the location permission and connecting none. */
function ensureScan(app: Context): Promise<void> {
  return ensurePermissions(app, request, Build_VERSION.SDK_INT() >= 31 ? [BLUETOOTH_SCAN, BLUETOOTH_CONNECT] : [ACCESS_FINE_LOCATION], "scan for Bluetooth devices");
}
function ensureConnect(app: Context): Promise<void> {
  return Build_VERSION.SDK_INT() >= 31 ? ensurePermissions(app, request, [BLUETOOTH_CONNECT], "connect to a Bluetooth device") : Promise.resolve();
}

class AndroidBleConnection implements Contract.BleConnection {
  readonly #queue: GattEpochQueue;
  readonly #getConnId: () => number;

  constructor(queue: GattEpochQueue, getConnId: () => number) {
    this.#queue = queue;
    this.#getConnId = getConnId;
  }

  read(key: Contract.Characteristic): Promise<Bytes> {
    return this.#queue.enqueue<Bytes>(() => LapisBluetooth.readCharacteristic(this.#getConnId(), uuid(key.service), uuid(key.characteristic)));
  }
  write(key: Contract.Characteristic, bytes: Uint8Array): Promise<void> {
    return this.#queue.enqueue<void>(() => LapisBluetooth.writeCharacteristic(this.#getConnId(), uuid(key.service), uuid(key.characteristic), bytes));
  }
  async close(): Promise<void> {
    this.#queue.poison("BLE connection closed");
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

async function connectDevice(app: Context, address: string): Promise<Contract.BleConnection> {
  await ensureConnect(app);
  return new Promise<Contract.BleConnection>((resolve, reject) => {
    let connId = -1;
    let settled = false;
    const queue = new GattEpochQueue(GATT_TIMEOUT_MS, () => {
      if (connId > 0) {
        const id = connId;
        connId = -1;
        LapisBluetooth.closeConnection(id);
      }
    });
    const connection = new AndroidBleConnection(queue, () => connId);

    connId = LapisBluetooth.connect(app, address, (kind, data, error) => {
      if (kind === 0) {
        if (settled) return;
        settled = true;
        if (error !== undefined && error !== "") {
          if (connId > 0) { LapisBluetooth.closeConnection(connId); connId = -1; }
          if (error.startsWith("PERMISSION_DENIED:")) reject(new PlatformError("PERMISSION_DENIED", error));
          else reject(new PlatformError("HARDWARE_UNAVAILABLE", error));
        } else {
          resolve(connection);
        }
      } else if (kind === 1) {
        if (error !== undefined && error !== "") queue.complete(undefined, new PlatformError("INTERNAL", error));
        else queue.complete(data === undefined ? new Uint8Array(0) : ownBytes(data));
      } else if (kind === 2) {
        if (error !== undefined && error !== "") queue.complete(undefined, new PlatformError("INTERNAL", error));
        else queue.complete(undefined);
      } else if (kind === 3) {
        if (!settled) {
          settled = true;
          reject(new PlatformError("HARDWARE_UNAVAILABLE", "BLE device disconnected"));
        }
        queue.poison("BLE device disconnected");
      }
    });
  });
}

export const scan: typeof Contract.scan = async options => {
  const timeout = options?.timeoutMs ?? 10000;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) throw new PlatformError("UNSUPPORTED_OPTION");
  const app = applicationContext();
  await ensureScan(app);
  const seen = new Set<string>();
  let syncError: PlatformError | undefined = undefined;
  let scanId = -1;
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  const feed = queuedFeed<Contract.Device>(() => {
    if (timer !== undefined) { clearTimeout(timer); timer = undefined; }
    if (scanId > 0) {
      const id = scanId;
      scanId = -1;
      LapisBluetooth.stopScan(id);
    }
  });
  const services = (options?.services ?? []).map(uuid);
  const started = LapisBluetooth.startScan(app, services, (kind, a, b) => {
    if (kind === 0 && a !== undefined) {
      if (seen.has(a)) return;
      seen.add(a);
      const addr = a;
      feed.push({ id: addr, name: b ?? null, connect: () => connectDevice(app, addr) });
    } else if (kind === 1) {
      const err = toError(a, b);
      syncError = err;
      feed.fail(err);
    }
  });
  if (started <= 0) {
    if (syncError !== undefined) throw syncError;
    throw new PlatformError("HARDWARE_UNAVAILABLE", "failed to start BLE scan");
  }
  scanId = started;
  timer = setTimeout(() => { void feed.close(); }, timeout);
  return feed;
};

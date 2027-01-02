// Android: @lapisui/bluetooth over `jni` of `lith:ffi` on framework BluetoothManager / BluetoothLeScanner / BluetoothGatt (no handwritten Java).
// Implements per-connection-epoch serialized GATT command queue with timeout poisoning and forced gatt.close().
import { jni } from "lith:ffi";
import type * as Contract from "../contract.d.ts";
import { ownBytes, PlatformError, type Bytes } from "@lapisui/capability-types";
import { aborted, queued } from "@lapisui/capability-types/feed";
import { application, ensurePermissions, systemService } from "@typelith/bindgen-android/context";
import { javaError } from "@typelith/bindgen-android/errors";
import {
  ArrayList, BluetoothDevice, BluetoothGatt, BluetoothGattCharacteristic, BluetoothManager,
  BluetoothProfile, Build_VERSION, ParcelUuid, ScanFilter_Builder, ScanResult, ScanSettings,
  ScanSettings_Builder, UUID,
  type BluetoothAdapter, type BluetoothLeScanner,
} from "../gen/android.gen.js";
import { GATT_TIMEOUT_MS } from "../gatt.js";
import { uuid } from "../uuid.js";
import { GattEpochQueue } from "./android-map.js";

const BLUETOOTH_SERVICE = "bluetooth"; // Context.BLUETOOTH_SERVICE
const BLUETOOTH_SCAN = "android.permission.BLUETOOTH_SCAN";
const BLUETOOTH_CONNECT = "android.permission.BLUETOOTH_CONNECT";
const ACCESS_FINE_LOCATION = "android.permission.ACCESS_FINE_LOCATION";

// BluetoothGatt.writeCharacteristic(characteristic, byte[], writeType) was added in API 33 (android.jar baseline is API 29).
const writeCharacteristic33 = jni.find("android.bluetooth.BluetoothGatt").method("writeCharacteristic", {
  arguments: ["android.bluetooth.BluetoothGattCharacteristic", "byte[]", "int"], return: "int",
});

/** From API 31 one dialog ("Nearby devices") covers both permissions; before, a scan needs the location permission and connecting none. */
function ensureScan(): Promise<void> {
  return ensurePermissions(Build_VERSION.SDK_INT >= 31 ? [BLUETOOTH_SCAN, BLUETOOTH_CONNECT] : [ACCESS_FINE_LOCATION], "scan for Bluetooth devices");
}
function ensureConnect(): Promise<void> {
  return Build_VERSION.SDK_INT >= 31 ? ensurePermissions([BLUETOOTH_CONNECT], "connect to a Bluetooth device") : Promise.resolve();
}

function enabledAdapter(): BluetoothAdapter {
  using raw = systemService(BLUETOOTH_SERVICE);
  if (raw === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "Bluetooth adapter is unavailable or disabled");
  using bm = new BluetoothManager(raw.as("android.bluetooth.BluetoothManager"));
  const adapter = bm.getAdapter();
  if (adapter === null || !adapter.isEnabled()) {
    adapter?.close();
    throw new PlatformError("HARDWARE_UNAVAILABLE", "Bluetooth adapter is unavailable or disabled");
  }
  return adapter;
}

function findCharacteristic(gatt: BluetoothGatt, serviceUuid: string, charUuid: string): BluetoothGattCharacteristic | string {
  using svcId = UUID.fromString(serviceUuid);
  if (svcId === null) return "service not found: " + serviceUuid;
  using svc = gatt.getService(svcId);
  if (svc === null) return "service not found: " + serviceUuid;
  using chId = UUID.fromString(charUuid);
  if (chId === null) return "characteristic not found: " + charUuid;
  const ch = svc.getCharacteristic(chId);
  return ch === null ? "characteristic not found: " + charUuid : ch;
}

class AndroidBleConnection implements Contract.BleConnection {
  readonly #queue: GattEpochQueue;
  readonly #getGatt: () => BluetoothGatt | null;

  constructor(queue: GattEpochQueue, getGatt: () => BluetoothGatt | null) {
    this.#queue = queue;
    this.#getGatt = getGatt;
  }

  read(key: Contract.Characteristic): Promise<Bytes> {
    return this.#queue.enqueue<Bytes>(() => {
      const gatt = this.#getGatt();
      if (gatt === null) return "connection closed";
      const found = findCharacteristic(gatt, uuid(key.service), uuid(key.characteristic));
      if (typeof found === "string") return found;
      using ch = found;
      return gatt.readCharacteristic(ch) ? undefined : "readCharacteristic returned false";
    });
  }

  write(key: Contract.Characteristic, bytes: Uint8Array): Promise<void> {
    return this.#queue.enqueue<void>(() => {
      const gatt = this.#getGatt();
      if (gatt === null) return "connection closed";
      const found = findCharacteristic(gatt, uuid(key.service), uuid(key.characteristic));
      if (typeof found === "string") return found;
      using ch = found;
      if (Build_VERSION.SDK_INT >= 33) {
        const code = writeCharacteristic33(gatt, ch, bytes, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
        return code === 0 ? undefined : "writeCharacteristic failed: " + code;
      }
      ch.setValue(bytes);
      return gatt.writeCharacteristic(ch) ? undefined : "writeCharacteristic returned false";
    });
  }

  async close(): Promise<void> {
    this.#queue.poison("BLE connection closed");
  }
  [Symbol.asyncDispose](): Promise<void> { return this.close(); }
}

async function connectDevice(address: string): Promise<Contract.BleConnection> {
  await ensureConnect();
  let device: BluetoothDevice | null;
  try {
    using adapter = enabledAdapter();
    device = adapter.getRemoteDevice(address);
  } catch (e) {
    if (e instanceof PlatformError) throw e;
    throw new PlatformError("HARDWARE_UNAVAILABLE", e instanceof jni.JavaException ? e.message : String(e));
  }
  if (device === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "invalid Bluetooth address: " + address);
  using _device = device;

  let gatt: BluetoothGatt | null = null;
  let gattCb: jni.Instance<"android.bluetooth.BluetoothGattCallback"> | null = null;
  let gattExt: jni.Extension<"android.bluetooth.BluetoothGattCallback", readonly []> | null = null;
  let closed = false;
  const closeGatt = (): void => {
    if (closed) return;
    closed = true;
    const g = gatt; gatt = null;
    const cb = gattCb; gattCb = null;
    const ext = gattExt; gattExt = null;
    if (g !== null) {
      void (async () => {
        try { await g.disconnect(); } catch {}
        try { await g.close_(); } catch {}
        finally { g.close(); cb?.close(); ext?.close(); }
      })();
    } else {
      cb?.close();
      ext?.close();
    }
  };

  let settled = false;
  const ready = Promise.withResolvers<Contract.BleConnection>();
  const failReady = (err: PlatformError): void => {
    if (settled) return;
    settled = true;
    closeGatt();
    ready.reject(err);
  };
  const queue = new GattEpochQueue(GATT_TIMEOUT_MS, closeGatt);
  const connection = new AndroidBleConnection(queue, () => gatt);

  // BluetoothGattCallback runs on a Binder thread (never UI). Waiting on legacy onCharacteristicRead ensures
  // c.getValue() is read before the Binder callback returns and Android reuses the characteristic buffer.
  gattExt = jni.find("android.bluetooth.BluetoothGattCallback").extend({
    arguments: [],
    methods: {
      onConnectionStateChange: {
        arguments: ["android.bluetooth.BluetoothGatt?", "int", "int"], return: "void", timeout: 0,
        call(self, rawGatt, status, newState) {
          self.close();
          if (status !== BluetoothGatt.GATT_SUCCESS) {
            rawGatt?.close();
            failReady(new PlatformError("HARDWARE_UNAVAILABLE", "GATT status " + status));
            queue.poison("BLE device disconnected");
            return;
          }
          if (newState === BluetoothProfile.STATE_CONNECTED) {
            if (rawGatt === null) { failReady(new PlatformError("HARDWARE_UNAVAILABLE", "discoverServices failed")); return; }
            void (async () => {
              using g = new BluetoothGatt(rawGatt);
              try {
                if (!(await g.discoverServices())) failReady(new PlatformError("HARDWARE_UNAVAILABLE", "discoverServices failed"));
              } catch (e) {
                failReady(new PlatformError("HARDWARE_UNAVAILABLE", String(e)));
              }
            })();
          } else {
            rawGatt?.close();
            if (newState === BluetoothProfile.STATE_DISCONNECTED) {
              failReady(new PlatformError("HARDWARE_UNAVAILABLE", "BLE device disconnected"));
              queue.poison("BLE device disconnected");
            }
          }
        },
      },
      onServicesDiscovered: {
        arguments: ["android.bluetooth.BluetoothGatt?", "int"], return: "void", timeout: 0,
        call(self, rawGatt, status) {
          self.close();
          rawGatt?.close();
          if (settled) return;
          if (status === BluetoothGatt.GATT_SUCCESS) {
            settled = true;
            ready.resolve(connection);
          } else {
            failReady(new PlatformError("HARDWARE_UNAVAILABLE", "service discovery status " + status));
          }
        },
      },
      onCharacteristicReadLegacy: {
        name: "onCharacteristicRead",
        arguments: ["android.bluetooth.BluetoothGatt?", "android.bluetooth.BluetoothGattCharacteristic?", "int"], return: "void",
        call(self, rawGatt, rawChar, status) {
          self.close();
          rawGatt?.close();
          using ch = rawChar === null ? null : new BluetoothGattCharacteristic(rawChar);
          if (Build_VERSION.SDK_INT >= 33) return;
          if (status === BluetoothGatt.GATT_SUCCESS) {
            const val = ch?.getValue() ?? null;
            queue.complete(val === null ? new Uint8Array(0) : ownBytes(val));
          } else {
            queue.complete(undefined, new PlatformError("INTERNAL", "read status " + status));
          }
        },
      },
      onCharacteristicRead: {
        name: "onCharacteristicRead",
        arguments: ["android.bluetooth.BluetoothGatt?", "android.bluetooth.BluetoothGattCharacteristic?", "byte[]?", "int"], return: "void", timeout: 0,
        call(self, rawGatt, rawChar, value, status) {
          self.close();
          rawGatt?.close();
          rawChar?.close();
          if (status === BluetoothGatt.GATT_SUCCESS) queue.complete(value === null ? new Uint8Array(0) : ownBytes(value));
          else queue.complete(undefined, new PlatformError("INTERNAL", "read status " + status));
        },
      },
      onCharacteristicWrite: {
        arguments: ["android.bluetooth.BluetoothGatt?", "android.bluetooth.BluetoothGattCharacteristic?", "int"], return: "void", timeout: 0,
        call(self, rawGatt, rawChar, status) {
          self.close();
          rawGatt?.close();
          rawChar?.close();
          if (status === BluetoothGatt.GATT_SUCCESS) queue.complete(undefined);
          else queue.complete(undefined, new PlatformError("INTERNAL", "write status " + status));
        },
      },
    },
  }).ref();
  gattCb = gattExt.create();

  try {
    gatt = await device.connectGatt(application(), false, gattCb, BluetoothDevice.TRANSPORT_LE);
  } catch (e) {
    closeGatt();
    if (e instanceof jni.JavaException && javaError(e).code === "PERMISSION_DENIED") throw javaError(e);
    throw new PlatformError("HARDWARE_UNAVAILABLE", e instanceof jni.JavaException ? e.message : String(e));
  }
  if (gatt === null) {
    closeGatt();
    throw new PlatformError("HARDWARE_UNAVAILABLE", "connectGatt returned null");
  }
  return await ready.promise;
}

export const scan: typeof Contract.scan = options => queued<Contract.Device>(async (emit, signal, end) => {
  const timeout = options?.timeoutMs ?? 10000;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) throw new PlatformError("UNSUPPORTED_OPTION");
  await ensureScan();
  if (signal.aborted) return;

  let scanner: BluetoothLeScanner | null = null;
  let scanCb: jni.Instance<"android.bluetooth.le.ScanCallback"> | null = null;
  let scanExt: jni.Extension<"android.bluetooth.le.ScanCallback", readonly []> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scanning = false;
  try {
    try {
      using adapter = enabledAdapter();
      scanner = adapter.getBluetoothLeScanner();
    } catch (e) {
      throw e instanceof PlatformError ? e : javaError(e);
    }
    if (scanner === null) throw new PlatformError("HARDWARE_UNAVAILABLE", "BluetoothLeScanner is unavailable");
    if (signal.aborted) return;

    const seen = new Set<string>();
    const services = (options?.services ?? []).map(uuid);
    const failed = Promise.withResolvers<never>();
    failed.promise.catch(() => {});

    // ScanCallback runs on Android's main Looper (UI thread): timeout: 0 ensures the UI never waits on TS.
    scanExt = jni.find("android.bluetooth.le.ScanCallback").extend({
      arguments: [],
      methods: {
        onScanResult: {
          arguments: ["int", "android.bluetooth.le.ScanResult?"], return: "void", timeout: 0,
          call(self, _callbackType, rawResult) {
            self.close();
            if (rawResult === null) return;
            using result = new ScanResult(rawResult);
            using dev = result.getDevice();
            if (dev === null) return;
            const addr = dev.getAddress();
            if (addr === null || seen.has(addr)) return;
            seen.add(addr);
            let name: string | null = null;
            try { name = dev.getName(); } catch {}
            if (name === null) {
              using record = result.getScanRecord();
              name = record?.getDeviceName() ?? null;
            }
            emit({ id: addr, name, connect: () => connectDevice(addr) });
          },
        },
        onScanFailed: {
          arguments: ["int"], return: "void", timeout: 0,
          call(self, errorCode) {
            self.close();
            failed.reject(new PlatformError("HARDWARE_UNAVAILABLE", "BLE scan failed: " + errorCode));
          },
        },
      },
    }).ref();
    scanCb = scanExt.create();

    using filters = services.length > 0 ? ArrayList.create() : null;
    if (filters !== null) {
      for (const u of services) {
        using b = ScanFilter_Builder.create();
        using pu = ParcelUuid.fromString(u);
        using b2 = b.setServiceUuid(pu);
        using f = (b2 ?? b).build();
        if (f !== null) filters.add(f);
      }
    }
    using sb = ScanSettings_Builder.create();
    using sb2 = sb.setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY);
    using settings = (sb2 ?? sb).build();
    await scanner.startScan(filters, settings, scanCb);
    scanning = true;
    if (signal.aborted) return;
    timer = setTimeout(end, timeout);
    await Promise.race([aborted(signal), failed.promise]);
  } catch (e) {
    if (e instanceof PlatformError) throw e;
    if (e instanceof jni.JavaException && javaError(e).code === "PERMISSION_DENIED") throw javaError(e);
    throw new PlatformError("HARDWARE_UNAVAILABLE", e instanceof jni.JavaException ? e.message : String(e));
  } finally {
    clearTimeout(timer);
    if (scanning && scanner !== null && scanCb !== null) {
      try { await scanner.stopScan(scanCb); } catch {}
    }
    scanCb?.close();
    scanExt?.close();
    scanner?.close();
  }
}, options?.signal);

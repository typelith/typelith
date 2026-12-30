import type * as Contract from "../contract.d.ts";
import { PlatformError, unsupported, webError, type Feed } from "@lapisui/capability-types";
import { GATT_TIMEOUT_MS } from "../gatt.js";
import { uuid } from "../uuid.js";

// Web Bluetooth is still absent from lib.dom.
interface Gatt {
  connect(): Promise<Gatt>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<{
    getCharacteristic(uuid: string): Promise<{
      readValue(): Promise<DataView>;
      writeValueWithResponse(data: Uint8Array): Promise<void>;
    }>;
  }>;
}
interface Peripheral extends EventTarget { id: string; name?: string; gatt?: Gatt }
interface Bluetooth {
  requestDevice(options: { filters: { services: readonly string[] }[] } | { acceptAllDevices: true }): Promise<Peripheral>;
}

const active = new WeakSet<Gatt>();

async function connect(device: Peripheral): Promise<Contract.BleConnection> {
  if (!device.gatt) throw new PlatformError("HARDWARE_UNAVAILABLE");
  const server = device.gatt;
  if (active.has(server)) throw new PlatformError("SYSTEM_POLICY");
  active.add(server);
  try { await server.connect(); }
  catch (error) { active.delete(server); throw webError(error); }

  const epoch = new AbortController();
  function retire() {
    if (epoch.signal.aborted) return;
    device.removeEventListener("gattserverdisconnected", retire);
    epoch.abort(new PlatformError("HARDWARE_UNAVAILABLE"));
    active.delete(server);
  }
  device.addEventListener("gattserverdisconnected", retire);
  async function close() {
    if (epoch.signal.aborted) return;
    retire();
    server.disconnect();
  }
  let tail = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(async () => {
      const { signal } = epoch;
      signal.throwIfAborted();
      let abort: (() => void) | undefined;
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort);
      });
      const timer = setTimeout(() => void close(), GATT_TIMEOUT_MS);
      try { return await Promise.race([operation(), cancelled]); }
      catch (error) { throw webError(error); }
      finally {
        clearTimeout(timer);
        if (abort !== undefined) signal.removeEventListener("abort", abort);
      }
    });
    tail = result.then(() => {}, () => {});
    return result;
  }

  async function characteristic(key: Contract.Characteristic) {
    // Web Bluetooth takes whole UUIDs and standard names, not the short forms
    const service = await server.getPrimaryService(uuid(key.service));
    epoch.signal.throwIfAborted();
    const value = await service.getCharacteristic(uuid(key.characteristic));
    epoch.signal.throwIfAborted();
    return value;
  }
  return {
    close, [Symbol.asyncDispose]: close,
    read(key) {
      return enqueue(async () => {
        const view = await (await characteristic(key)).readValue();
        return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
      });
    },
    write(key, bytes) {
      const copy = bytes.slice();
      return enqueue(async () => (await characteristic(key)).writeValueWithResponse(copy));
    },
  };
}

export async function scan(options?: { services?: readonly string[]; timeoutMs?: number }): Promise<Feed<Contract.Device>> {
  const bluetooth = (globalThis.navigator as Navigator & { bluetooth?: Bluetooth })?.bluetooth;
  if (!bluetooth?.requestDevice) unsupported();
  const timeout = options?.timeoutMs ?? 1; // the chooser has none: only its validity is asked
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || timeout > 2147483647) throw new PlatformError("UNSUPPORTED_OPTION");
  const services = options?.services?.map(uuid);
  try {
    const device = await bluetooth.requestDevice(services?.length
      ? { filters: [{ services }] } : { acceptAllDevices: true });
    let closed = false;
    async function close() { closed = true; }
    return {
      close, [Symbol.asyncDispose]: close,
      async *[Symbol.asyncIterator]() {
        if (closed) return;
        closed = true;
        yield { id: device.id, name: device.name ?? null, connect: () => connect(device) };
      },
    };
  } catch (error) {
    if (error instanceof Error && error.name === "NotFoundError") throw new PlatformError("USER_CANCELLED", error);
    throw webError(error);
  }
}

scan satisfies typeof Contract.scan;

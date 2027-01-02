import type { Bytes, Feed, Lease } from "@lapisui/capability-types";

export interface Device { id: string; name: string | null; connect(): Promise<BleConnection> }
export interface Characteristic { service: string; characteristic: string }
// One serialized GATT queue per connection epoch. An operation that takes longer than 30 s, the ATT transaction timeout, retires the epoch,
// rejects queued work and closes the transport before any late callback can be reused.
export interface BleConnection extends Lease {
  read(key: Characteristic): Promise<Bytes>;
  write(key: Characteristic, bytes: Uint8Array): Promise<void>;
}
// Web requires user activation and yields only the device granted by the chooser. A browser lets a connection read and write only the
// services named in `services`: without them, connect() works and every read and write is refused.
/** `timeoutMs`: how long the scan runs, not what is done with a device it found. The browser's chooser stays open until the user is done. */
export declare function scan(options?: { services?: readonly string[]; timeoutMs?: number; signal?: AbortSignal }): Feed<Device>;

import { HOT_APPLIED, HOT_ABORTED_INIT } from "../../emit/ir/m5-abi.gen.ts";

/** Prepare through dev.run, then publish synchronously while the candidate is still current. */
export type PrepareReconnect = (replacement: HotChannel) => Promise<() => void>;

/** One authenticated hot/1 connection. The gateway owns the TCP and CBOR framing. */
export interface HotChannel {
  /** Uninstalling also cancels any uncommitted candidate. */
  setReconnect?(prepare: PrepareReconnect | undefined): void;
  /** Undefined on timeout. A timed-out connection must not be reused. */
  /** `cancel` aborting settles the read with undefined and frees the reader (HotBarrier's paused clock expired). */
  read(timeoutMs?: number, cancel?: AbortSignal): Promise<Record<string, unknown> | undefined>;
  write(frame: Record<string, unknown>): Promise<void>;
}

export interface HotHello {
  page: number;
  arena: bigint;
  size: bigint;
  next: bigint;
  epoch: bigint;
  symbols: [string, bigint][];
}

function uint(value: unknown): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  if (typeof value === "bigint" && value >= 0n && value <= 0xffffffffffffffffn) return value;
  throw new Error("invalid hot/1 unsigned integer");
}

export async function readHello(channel: HotChannel): Promise<HotHello> {
  const hello = await channel.read();
  if (!hello || hello["version"] !== 1 || hello["type"] !== "dev.hello" || hello["role"] !== "hot") {
    throw new Error("invalid executor hello");
  }
  const epoch = uint(hello["hotEpoch"]);
  await channel.write({ version: 1, type: "dev.ready" });
  const frame = await channel.read();
  if (!frame || frame["version"] !== 1 || frame["type"] !== "dev.hotArena" || frame["hotVersion"] !== 2) {
    throw new Error("invalid executor arena");
  }
  const page = Number(uint(frame["page"]));
  const arena = uint(frame["base"]);
  const size = uint(frame["size"]);
  const next = uint(frame["next"]);
  const rows = frame["symbols"];
  if (page === 0 || page > 0x40000000 || (page & (page - 1)) !== 0 ||
      arena % BigInt(page) !== 0n || size === 0n || size % BigInt(page) !== 0n ||
      next % BigInt(page) !== 0n || next < arena || next > arena + size || !Array.isArray(rows)) {
    throw new Error("invalid executor arena layout");
  }
  const symbols = new Array<[string, bigint]>();
  const names = new Set<string>();
  const decoder = new TextDecoder();
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2 || !(row[0] instanceof Uint8Array)) {
      throw new Error("invalid executor symbol");
    }
    const name = decoder.decode(row[0]);
    if (names.has(name)) throw new Error("invalid executor duplicate symbol");
    names.add(name);
    symbols.push([name, uint(row[1])]);
  }
  return { page, arena, size, next, epoch, symbols };
}

interface Segment {
  address: bigint;
  size: bigint;
  protection: number;
  content: Uint8Array;
}

/** Even a short final chunk never spans two segments. The receiver reads each
 * payload straight into the corresponding uncommitted arena range. */
export async function transfer(channel: HotChannel, id: number, epoch: bigint, flags: bigint,
    entry: bigint, segments: Segment[]): Promise<void> {
  segments.sort((a, b) => a.address < b.address ? -1 : a.address > b.address ? 1 : 0);
  const layout = segments.map(s => [s.address, s.size, s.protection, s.content.byteLength]);
  await channel.write({ version: 1, type: "dev.hotBegin", hotVersion: 2, id, hotEpoch: epoch, flags, entry, segments: layout });
  let offset = 0;
  for (const segment of segments) {
    const bytes = segment.content;
    for (let i = 0; i < bytes.byteLength; i += 262144) {
      const data = bytes.subarray(i, Math.min(i + 262144, bytes.byteLength));
      await channel.write({ version: 1, type: "dev.stream", kind: "codeArena", owner: null, id, event: "chunk", offset, data });
      offset += data.byteLength;
    }
  }
  await channel.write({ version: 1, type: "dev.stream", kind: "codeArena", owner: null, id, event: "finished", bytes: offset });
}

export function receipt(reply: Record<string, unknown> | undefined, id: number, epoch: bigint, next: bigint): number | undefined {
  if (reply === undefined) return undefined;
  const status = uint(reply["status"]);
  if (reply["version"] !== 1 || reply["type"] !== "dev.hotReceipt" || reply["hotVersion"] !== 2 ||
      reply["id"] !== id || status > HOT_ABORTED_INIT || uint(reply["next"]) !== next ||
      uint(reply["hotEpoch"]) !== epoch + (status === HOT_APPLIED ? 1n : 0n)) {
    throw new Error("invalid hot/1 commit receipt");
  }
  return Number(status);
}

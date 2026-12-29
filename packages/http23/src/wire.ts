// Values as they cross into crates/lith-http23: headers as "name: value" lines, a peer as its fields on lines, limits as numbers.
import type { ConnectOptions, FlowLimits, Liveness, Peer } from "./types.js";

export function headerPairs(lines: string): [string, string][] {
  const pairs: [string, string][] = [];
  let at = 0;
  while (at < lines.length) {
    const end = lines.indexOf("\n", at);
    const colon = lines.indexOf(": ", at);
    pairs.push([lines.slice(at, colon), lines.slice(colon + 2, end)]);
    at = end + 1;
  }
  return pairs;
}

export function headerLines(headers: Headers): string {
  let lines = "";
  headers.forEach((value, name) => {
    lines += name + ": " + value + "\n";
  });
  return lines;
}

export function peerOf(text: string): Peer {
  const [kind, first = "", second = "", third = ""] = text.split("\n");
  switch (kind) {
    case "unix": return { kind, uid: Number(first), pid: second === "" ? null : Number(second), accepted: BigInt(third) };
    case "pipe": return { kind, sid: first };
    case "udp": return { kind, address: first, port: Number(second), fingerprint: third === "" ? null : third };
    case "stdio": return { kind };
    default: return { kind: "stream", label: text.slice(text.indexOf("\n") + 1) }; // a label may have several lines
  }
}

/** A whole number within bounds, or the default. */
export function whole(name: string, value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(name + " must be a whole number from " + min + " to " + max);
  return value;
}

const DAY = 86400000;
const MAX_WINDOW = 2147483647;

export interface Flow {
  streamWindow: number;
  connectionWindow: number;
  keepAliveMs: number;
  idleTimeoutMs: number;
}

/** The defaults of types.ts. */
export function flowOf(options: FlowLimits & Liveness, datagrams: boolean, client: boolean): Flow {
  return {
    streamWindow: whole("streamWindow", options.streamWindow, 512 * 1024, 1024, MAX_WINDOW),
    connectionWindow: whole("connectionWindow", options.connectionWindow, (client ? 64 : 8) * 1024 * 1024, 65535, MAX_WINDOW),
    keepAliveMs: whole("keepAliveMs", options.keepAliveMs, datagrams ? 10000 : 0, 0, DAY),
    idleTimeoutMs: whole("idleTimeoutMs", options.idleTimeoutMs, 30000, 1, DAY),
  };
}
export function connectTimeout(options: ConnectOptions): number {
  return whole("connectTimeoutMs", options.connectTimeoutMs, 10000, 1, DAY);
}

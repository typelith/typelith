import { Net } from "lith:internal:system";
import { __encodeDnsServers } from "./dns-util.js";

export type DnsRecordType = "A" | "AAAA" | "CNAME" | "NS" | "PTR" | "TXT" | "MX" | "SRV";

export interface MxRecord {
  readonly preference: number;
  readonly exchange: string;
}

export interface SrvRecord {
  readonly priority: number;
  readonly weight: number;
  readonly port: number;
  readonly target: string;
}

export interface DnsServer {
  /** IP literal or hostname of the DNS server, e.g. "1.1.1.1" or "dns.google". */
  readonly host: string;
  /** Port number (default: 53 for "udp" | "tcp", 853 for "tls"). */
  readonly port?: number;
  /** DNS wire transport (default: "udp", with automatic TCP fallback on truncation). */
  readonly transport?: "udp" | "tcp" | "tls";
  /** TLS SNI hostname for DNS over TLS (defaults to `host`). */
  readonly serverName?: string;
  /** Extra PEM CA bundle for private DoT servers, combined with built-in trust roots. */
  readonly ca?: string;
}

export interface ResolveOptions<T extends DnsRecordType = "A"> {
  readonly type?: T;
  readonly servers?: readonly (string | DnsServer)[];
  readonly timeout?: number;
  readonly signal?: AbortSignal;
}

export function resolve(hostname: string, options?: ResolveOptions<"A" | "AAAA" | "CNAME" | "NS" | "PTR" | "TXT">): Promise<string[]>;
export function resolve(hostname: string, options: ResolveOptions<"MX">): Promise<MxRecord[]>;
export function resolve(hostname: string, options: ResolveOptions<"SRV">): Promise<SrvRecord[]>;
export async function resolve(hostname: string, options?: ResolveOptions<DnsRecordType>): Promise<string[] | MxRecord[] | SrvRecord[]> {
  if (typeof hostname !== "string" || hostname.trim() === "") {
    throw new TypeError("Expected a non-empty hostname");
  }
  const signal = options?.signal;
  if (signal?.aborted) throw signal.reason;
  const recordType: DnsRecordType = options?.type ?? "A";
  const timeout = options?.timeout === undefined ? 0 : options.timeout;
  if (!(timeout >= 0 && Number.isFinite(timeout))) {
    throw new RangeError("DNS timeout must be a non-negative finite number");
  }
  const encoded = __encodeDnsServers(options?.servers);
  const query = Net.resolveDns(
    hostname,
    recordType,
    encoded.transports,
    encoded.hosts,
    encoded.ports,
    encoded.serverNames,
    encoded.cas,
    Math.trunc(timeout),
  );
  const result = signal === undefined ? await query : await new Promise<Awaited<typeof query>>((res, rej) => {
    const onAbort = (): void => rej(signal.reason);
    if (signal.aborted) { rej(signal.reason); return; }
    signal.addEventListener("abort", onAbort, { once: true });
    query.then(
      (v) => { signal.removeEventListener("abort", onAbort); res(v); },
      (e) => { signal.removeEventListener("abort", onAbort); rej(e); },
    );
  });
  if (recordType === "MX") {
    const exchanges = result.strings();
    const preferences = result.preferences();
    const out: MxRecord[] = [];
    for (let i = 0; i < exchanges.length; i++) {
      out.push({ preference: preferences[i]!, exchange: exchanges[i]! });
    }
    return out;
  }
  if (recordType === "SRV") {
    const targets = result.strings();
    const priorities = result.priorities();
    const weights = result.weights();
    const ports = result.ports();
    const out: SrvRecord[] = [];
    for (let i = 0; i < targets.length; i++) {
      out.push({ priority: priorities[i]!, weight: weights[i]!, port: ports[i]!, target: targets[i]! });
    }
    return out;
  }
  return result.strings();
}

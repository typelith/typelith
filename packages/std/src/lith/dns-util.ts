import { RangeError, TypeError } from "../values/errors.js";

export interface __DnsServerLike {
  readonly host: string;
  readonly port?: number;
  readonly transport?: "udp" | "tcp" | "tls";
  readonly serverName?: string;
  readonly ca?: string;
}

export interface __EncodedDnsServers {
  readonly transports: string[];
  readonly hosts: string[];
  readonly ports: number[];
  readonly serverNames: string[];
  readonly cas: string[];
}

function checkPort(value: number): number {
  if (!(value >= 0 && value <= 65535 && Number.isInteger(value))) {
    throw new RangeError("Invalid DNS server port");
  }
  return value;
}

function parseServerString(raw: string): { transport: string; host: string; port: number; serverName: string } {
  let text = raw.trim();
  if (text === "") throw new TypeError("DNS server host cannot be empty");
  let transport = "udp";
  const schemeAt = text.indexOf("://");
  if (schemeAt >= 0) {
    const scheme = text.slice(0, schemeAt).toLowerCase();
    if (scheme === "udp" || scheme === "dns") transport = "udp";
    else if (scheme === "tcp") transport = "tcp";
    else if (scheme === "tls" || scheme === "dot") transport = "tls";
    else throw new TypeError("Unsupported DNS server scheme: " + scheme);
    text = text.slice(schemeAt + 3);
  }
  let host = text;
  let port = 0;
  if (text.startsWith("[")) {
    const close = text.indexOf("]");
    if (close < 0) throw new TypeError("Invalid IPv6 DNS server address: " + raw);
    host = text.slice(1, close);
    const rest = text.slice(close + 1);
    if (rest.startsWith(":")) port = checkPort(Number(rest.slice(1)));
    else if (rest !== "") throw new TypeError("Invalid IPv6 DNS server address: " + raw);
  } else {
    const firstColon = text.indexOf(":");
    const lastColon = text.lastIndexOf(":");
    if (firstColon > 0 && firstColon === lastColon) {
      host = text.slice(0, firstColon);
      port = checkPort(Number(text.slice(firstColon + 1)));
    }
  }
  if (host === "") throw new TypeError("DNS server host cannot be empty");
  return { transport, host, port, serverName: "" };
}

export function __encodeDnsServers(servers: readonly (string | __DnsServerLike)[] | undefined): __EncodedDnsServers {
  const transports: string[] = [];
  const hosts: string[] = [];
  const ports: number[] = [];
  const serverNames: string[] = [];
  const cas: string[] = [];
  if (servers === undefined) return { transports, hosts, ports, serverNames, cas };
  for (let i = 0; i < servers.length; i++) {
    const entry = servers[i]!;
    if (typeof entry === "string") {
      const parsed = parseServerString(entry);
      transports.push(parsed.transport);
      hosts.push(parsed.host);
      ports.push(parsed.port);
      serverNames.push(parsed.serverName);
      cas.push("");
    } else {
      const host = entry.host.trim();
      if (host === "") throw new TypeError("DNS server host cannot be empty");
      const transport = entry.transport ?? "udp";
      if (transport !== "udp" && transport !== "tcp" && transport !== "tls") {
        throw new TypeError("Unsupported DNS transport: " + String(transport));
      }
      transports.push(transport);
      hosts.push(host);
      ports.push(entry.port === undefined ? 0 : checkPort(entry.port));
      serverNames.push(entry.serverName ?? "");
      cas.push(entry.ca ?? "");
    }
  }
  return { transports, hosts, ports, serverNames, cas };
}

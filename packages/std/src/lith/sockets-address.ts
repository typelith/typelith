// What names an end of a socket, for lith:sockets and lith:http.
import { RangeError, TypeError } from "../values/errors.js";

export type SocketAddress =
  | { readonly hostname: string; readonly port: number }
  | { readonly path: string };

export function checkPort(value: number, allowZero: boolean): number {
  const min = allowZero ? 0 : 1;
  if (!(value >= min && value <= 65535 && Number.isInteger(value))) {
    throw new RangeError("Invalid socket port: " + String(value));
  }
  return value;
}

export function parseHostPortString(raw: string, allowZeroPort: boolean): { hostname: string; port: number } {
  const text = raw.trim();
  if (text.startsWith("[")) {
    const close = text.indexOf("]");
    if (close < 0 || text[close + 1] !== ":") {
      throw new TypeError("Invalid IPv6 socket address: " + raw);
    }
    const hostname = text.slice(1, close);
    const port = checkPort(Number(text.slice(close + 2)), allowZeroPort);
    if (hostname === "") throw new TypeError("Invalid IPv6 socket address: " + raw);
    return { hostname, port };
  }
  const colon = text.lastIndexOf(":");
  if (colon <= 0 || text.indexOf(":") !== colon) {
    throw new TypeError("Socket address string must be 'hostname:port' or '[ipv6]:port': " + raw);
  }
  const hostname = text.slice(0, colon);
  const port = checkPort(Number(text.slice(colon + 1)), allowZeroPort);
  return { hostname, port };
}

export function normalizeAddress(
  address: SocketAddress | string,
  allowZeroPort: boolean,
): { kind: "tcp"; hostname: string; port: number } | { kind: "local"; path: string } {
  if (typeof address === "string") {
    const parsed = parseHostPortString(address, allowZeroPort);
    return { kind: "tcp", hostname: parsed.hostname, port: parsed.port };
  }
  if (address === null || typeof address !== "object") {
    throw new TypeError("Invalid socket address");
  }
  if ("path" in address && typeof address.path === "string") {
    if (address.path === "") throw new TypeError("Socket path cannot be empty");
    return { kind: "local", path: address.path };
  }
  if ("hostname" in address && typeof address.hostname === "string" && "port" in address) {
    if (address.hostname === "") throw new TypeError("Socket hostname cannot be empty");
    return { kind: "tcp", hostname: address.hostname, port: checkPort(address.port, allowZeroPort) };
  }
  throw new TypeError("Expected { hostname, port }, 'hostname:port', or { path }");
}

export function formatEndpoint(addr: string, port: number): string | undefined {
  if (addr === "") return undefined;
  if (port === 0) return addr;
  return addr.indexOf(":") >= 0 ? `[${addr}]:${port}` : `${addr}:${port}`;
}

export function defaultEndpoint(): string { return tcpEndpoint(0); }

export function tcpEndpoint(port: number, host = "127.0.0.1"): string {
  return "tcp://" + (host.includes(":") ? "[" + host + "]" : host) + ":" + port;
}

export function parseEndpoint(endpoint: string): { host: string; port: number } {
  const parts = /^tcp:\/\/(\d+\.\d+\.\d+\.\d+|\[[0-9a-fA-F:]+\]):([0-9]{1,5})$/.exec(endpoint);
  if (parts && Number(parts[2]) <= 65535) {
    const ip = parts[1]!;
    const host = ip.startsWith("[") ? ip.slice(1, -1) : ip;
    if (host.includes(":")) {
      const groups = host.split(":").filter(s => s.length);
      const valid = !/^:[^:]|[^:]:$/.test(host) && groups.every(s => s.length <= 4) && !host.includes(":::") &&
        (host.includes("::") ? groups.length < 8 && host.split("::").length === 2 : groups.length === 8);
      if (valid && /[1-9a-f]/i.test(host)) return { host, port: Number(parts[2]) };
    } else if (host !== "0.0.0.0" && host.split(".").every(s => Number(s) <= 255 && String(Number(s)) === s)) {
      return { host, port: Number(parts[2]) };
    }
  }
  throw new Error("Invalid LITH_DEV_ENDPOINT");
}

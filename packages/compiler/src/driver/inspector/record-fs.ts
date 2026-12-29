// The recorder's file interface over the driver host.
import type { DriverHost } from "../host.ts";
import type { RecordFs } from "./record-trace.ts";

export function recordFs(host: Pick<DriverHost, "mkdirp" | "writeFile" | "readFile" | "exists" | "join" | "cacheFs" | "background">): RecordFs {
  return {
    later: host.background,
    mkdirp: p => host.mkdirp(p),
    write: (p, data) => host.writeFile(p, data),
    append: (p, text) => host.cacheFs.append(p, text),
    read: p => host.readFile(p),
    exists: p => host.exists(p),
    remove: p => host.cacheFs.remove(p),
    rename: (a, b) => host.cacheFs.rename(a, b),
    join: (...parts) => host.join(...parts),
  };
}

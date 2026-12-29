import { TIERS } from "../../driver/cache/store.ts";
import { Args } from "../../driver/commands/args.ts";

interface Entry {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}
export interface CacheIO {
  readonly join: (...parts: string[]) => string;
  readonly dirname: (path: string) => string;
  stat(path: string): { size: number; isDirectory(): boolean } | undefined;
  entries(path: string): Entry[];
  renameSync(from: string, to: string): void;
  tempPathFor(path: string): string;
  remove(path: string): void;
}

export function directories(io: CacheIO, path: string): Entry[] {
  const st = io.stat(path);
  if (!st) return [];
  if (!st.isDirectory()) throw Error("Expected physical directory " + path);
  try { return io.entries(path); }
  catch (e) { // a rotation took it between the two looks
    if ((e as { code?: string }).code === "ENOENT") return [];
    throw e;
  }
}

function size(io: CacheIO, path: string): number {
  let bytes = 0;
  for (const item of directories(io, path)) {
    const file = io.join(path, item.name);
    if (item.isDirectory()) bytes += size(io, file);
    if (item.isFile()) bytes += io.stat(file)?.size ?? 0;
  }
  return bytes;
}

export function manageCache(io: CacheIO, root: string, argv: readonly string[]) {
  const a = new Args(argv, [], ["--max-size"]);
  a.count(1);
  const op = a.words[0]!;
  if (!["status", "gc", "clean"].includes(op) || (op !== "gc" && a.has("--max-size"))) throw Error("Expected status, gc [--max-size N] or clean");
  const m = /^(\d+)([KMG]?)$/i.exec(a.get("--max-size") ?? "8G");
  if (!m) throw Error("Invalid cache size");
  const limit = Number(m[1]) * 1024 ** ["", "K", "M", "G"].indexOf(m[2]!.toUpperCase());
  if (!Number.isSafeInteger(limit)) throw Error("Invalid cache size");
  // Refuse links in intermediate cache-owned components before any deletion.
  for (const path of [io.dirname(root), root]) {
    const stat = io.stat(path);
    if (stat && !stat.isDirectory()) throw Error("Expected physical directory " + path);
  }
  const base = io.dirname(root);
  const tiers: Record<string, Record<string, number>> = {};
  const live = { cur: 0, old: 0 };
  for (const gen of ["cur", "old"] as const) {
    const path = io.join(root, gen);
    directories(io, path);
    for (const tier of TIERS) {
      const used = size(io, io.join(path, tier));
      (tiers[tier] ??= {})[gen] = used;
      live[gen] += used;
    }
  }
  // Beside the two generations lith-tier0/ holds what a killed eviction left behind and the directories of other formats.
  let bytes = size(io, base), reclaimed = 0;
  let stale = bytes - size(io, io.join(root, "cur")) - size(io, io.join(root, "old"));
  const drop = (path: string): void => {
    const st = io.stat(path);
    if (!st) return;
    const freed = st.isDirectory() ? size(io, path) : st.size;
    const trash = io.tempPathFor(path);
    io.renameSync(path, trash);
    io.remove(trash);
    reclaimed += freed;
    bytes -= freed;
  };
  if (op !== "status") {
    for (const item of directories(io, base)) if (io.join(base, item.name) !== root) drop(io.join(base, item.name));
    for (const item of directories(io, root)) if (item.name !== "cur" && item.name !== "old") drop(io.join(root, item.name));
    stale = 0;
    for (const gen of ["old", "cur"] as const) {
      if (op === "gc" && live.cur + live.old <= limit) break;
      drop(io.join(root, gen));
      for (const tier of TIERS) tiers[tier]![gen] = 0;
      live[gen] = 0;
    }
  }
  return { root, tiers, bytes, reclaimed, stale };
}

// An installed toolchain as a build needs it: which one is chosen, and the shards of the runtime that it lacks.
import { decodePacket } from "../cdp.ts";
import { DEFAULT_SOURCE } from "./registry.ts";
import { open, type Member, type Release, type Remote, type Runtime, type SourceIO } from "./source.ts";

export interface ToolchainIO extends SourceIO {
  readonly join: (...parts: string[]) => string;
  readonly dirname: (path: string) => string;
  readonly resolve: (...parts: string[]) => string;
  exists(path: string): boolean;
  dirs(path: string): string[];
  /** The names of the files in a directory, none when it is not there. */
  files(path: string): string[];
  size(path: string): number | undefined;
  mkdir(path: string): void;
  write(path: string, data: Uint8Array, mode?: number): void;
  /** A name beside `path` that nobody else takes. */
  temp(path: string): string;
  rename(from: string, to: string): void;
  /** A symbolic link at `path`, or false where none can be made. */
  link(target: string, path: string): boolean;
  /** Also a directory; nothing when it is not there. */
  remove(path: string): void;
}
export interface ToolchainContext {
  home: string;
  cwd: string;
  triple: string;
  env(name: string): string | undefined;
}

export const LISTS = "share/lith/files";
export interface Listed { component: string; target: string; files: Record<string, [sha256: string, size: number]> }

export function segment(s: string): string {
  if (typeof s !== "string" || !/^[a-zA-Z0-9][\w.+-]*$/.test(s)) throw Error("Invalid toolchain version or target");
  return s;
}

export function read(io: ToolchainIO, path: string): string { return new TextDecoder().decode(io.read(path)); }
export const json = (data: object): Uint8Array => new TextEncoder().encode(JSON.stringify(data, null, 2) + "\n");

export function settings(io: ToolchainIO, home: string, cwd: string) {
  const { join, dirname } = io;
  const file = join(home, "config.json");
  const config = (io.exists(file) ? decodePacket(read(io, file)) : {}) as { defaultToolchain?: string; default?: string; source?: Remote };
  let dir = cwd;
  while (!io.exists(join(dir, "package.json")) && !io.exists(join(dir, ".git")) && dir !== dirname(dir)) dir = dirname(dir);
  const pkg = join(dir, "package.json");
  const manifest = (path: string) => (io.exists(path) ? decodePacket(read(io, path)) : {}) as { lith?: { toolchain?: string } };
  // As the launcher chooses (host-native/src/dispatch.ts): the nearest pin, which may be above the package that `pin` writes to
  let pin: string | undefined;
  for (let at = cwd; ; at = dirname(at)) {
    pin = manifest(join(at, "package.json")).lith?.toolchain;
    if (pin !== undefined || at === dirname(at)) break;
  }
  const wanted = pin ?? config.defaultToolchain ?? config.default;
  const chosen = wanted === undefined ? undefined : segment(wanted);
  return { file, config, pkg, project: manifest(pkg), chosen, version: chosen ?? "dev" };
}

/** Puts the files of a layer into `prefix`, each whole or not there, and its list `name` after them. An archive of a shard comes after what
 * belongs to it. */
export function lay(io: ToolchainIO, prefix: string, name: string, listed: Omit<Listed, "files">, members: Map<string, Member>): void {
  const files: Listed["files"] = {};
  const last = (path: string): boolean => path.endsWith(".a");
  for (const [path, { data, executable }] of [...members].sort(([a], [b]) => Number(last(a)) - Number(last(b)))) {
    if (!/^(bin|include|lib|share)\//.test(path)) throw Error("Invalid toolchain path " + path);
    const file = io.join(prefix, path);
    io.mkdir(io.dirname(file));
    io.write(file, data, executable ? 0o755 : 0o644);
    files[path] = [io.digest(data), data.length];
  }
  io.mkdir(io.join(prefix, LISTS));
  io.write(io.join(prefix, LISTS, name + ".json"), json({ ...listed, files }));
}

export const runtimeDir = (target: string): string => "lib/lith/" + target + "/";

export type Source = ReturnType<typeof open>;

export async function layShard(io: ToolchainIO, prefix: string, from: Source, runtime: Runtime, key: string): Promise<void> {
  const shard = runtime.shards[key];
  if (shard?.layer === undefined) throw Error("the release has no layer for the shard " + key + " of " + runtime.target);
  const members = await from.layer(shard.layer), archive = members.get(runtimeDir(runtime.target) + shard.path);
  if (!archive || io.digest(archive.data) !== shard.sha256) throw Error("the layer of the shard " + key + " has another archive than release.json names");
  lay(io, prefix, "runtime-" + runtime.target + "-" + key, { component: "runtime", target: runtime.target }, members);
}

export function remoteOf(ctx: ToolchainContext, config: { source?: Remote }): Remote {
  const registry = ctx.env("LITH_REGISTRY");
  return registry ? { kind: "oci", url: registry } : config.source ?? DEFAULT_SOURCE;
}

/** Fetches the shards `keys` of `target` into an installed toolchain: the layers that its release.json names. A prefix that no release was
 * installed into has nowhere to get them from: then this does nothing. */
export async function fetchShards(io: ToolchainIO, ctx: ToolchainContext, prefix: string, target: string, keys: readonly string[],
  say: (text: string) => void): Promise<void> {
  const file = io.join(prefix, runtimeDir(target) + "release.json");
  if (!io.exists(file)) return;
  const { runtime } = decodePacket(read(io, file)) as Release;
  const from = open(io, remoteOf(ctx, settings(io, ctx.home, ctx.cwd).config));
  for (const key of keys) {
    say("fetching the runtime shard " + key + " for " + target + ", " + ((runtime.shards[key]?.layer?.size ?? 0) / 1048576).toFixed(1) + " MB\n");
    await layShard(io, prefix, from, runtime, key);
  }
}

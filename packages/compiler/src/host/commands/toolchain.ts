import { decodePacket } from "../cdp.ts";
import { Args } from "../../driver/commands/args.ts";
import { DEFAULT_SOURCE } from "./registry.ts";
import { llvmMembers } from "./llvm.ts";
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

/** In a prefix: what the release says of itself, and beside it a list for each installed layer, `files/<name>.json`, with the hash and the size
 * of its files. A layer that comes later adds its own list, so installations that run at once do not write the same file. */
export const RELEASE_FILE = "share/lith/release.json", LISTS = "share/lith/files";
interface Listed { component: string; target: string; files: Record<string, [sha256: string, size: number]> }

function segment(s: string): string {
  if (typeof s !== "string" || !/^[a-zA-Z0-9][\w.+-]*$/.test(s)) throw Error("Invalid toolchain version or target");
  return s;
}

function read(io: ToolchainIO, path: string): string { return new TextDecoder().decode(io.read(path)); }
const json = (data: object): Uint8Array => new TextEncoder().encode(JSON.stringify(data, null, 2) + "\n");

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

/** Whether the installed toolchain at `prefix` has the files it was installed with. Shards that were not needed yet are `absent`, which is
 * no fault. `version`: what it must be; undefined takes it as it is. */
export function health(io: ToolchainIO, prefix: string, version: string | undefined) {
  const { join } = io;
  const damaged: string[] = [], absent: string[] = [], components: string[] = [], targets: string[] = [];
  const release = join(prefix, RELEASE_FILE), lists = io.files(join(prefix, LISTS));
  if (!io.exists(release) || lists.length === 0) {
    return { version, prefix, components, targets, absent, damaged, problem: "no installed toolchain: " + release + " or the lists of its files are missing", ok: false };
  }
  const found = (decodePacket(read(io, release)) as { version: string }).version;
  if (version !== undefined && found !== version) throw Error("Unexpected toolchain version " + found + ", expected " + version);
  for (const name of lists) {
    const listed = decodePacket(read(io, join(prefix, LISTS, name))) as Listed;
    const { component, target } = listed;
    if (!components.includes(component)) components.push(component);
    for (const path of Object.keys(listed.files)) {
      const [sha256, size] = listed.files[path]!;
      const file = join(prefix, path);
      if (io.size(file) !== size || io.digest(io.read(file)) !== sha256) damaged.push(path);
    }
    const manifest = join(prefix, "lib/lith", target, "manifest.json");
    if (component !== "runtime" || targets.includes(target) || !io.exists(manifest) || damaged.includes("lib/lith/" + target + "/manifest.json")) continue;
    targets.push(target);
    const { shards } = decodePacket(read(io, manifest)) as Runtime;
    for (const key of Object.keys(shards))
      if (!io.exists(join(prefix, "lib/lith", target, shards[key]!.path))) absent.push(target + "/" + shards[key]!.path);
  }
  return { version: found, prefix, components, targets, absent, damaged, ok: damaged.length === 0 && targets.length > 0 };
}

/** Puts the files of a layer into `prefix`, each whole or not there, and its list `name` after them. An archive of a shard comes after what
 * belongs to it. */
function lay(io: ToolchainIO, prefix: string, name: string, listed: Omit<Listed, "files">, members: Map<string, Member>): void {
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

const runtimeDir = (target: string): string => "lib/lith/" + target + "/";

type Source = ReturnType<typeof open>;

/** The component `runtime`, with the manifest.json that the driver reads and the release.json that says where the other shards are. */
async function layRuntime(io: ToolchainIO, prefix: string, from: Source, { release, text }: { release: Release; text: Uint8Array }): Promise<void> {
  const { target, shards } = release.runtime, base = runtimeDir(target);
  const component = release.components.find(c => c.name === "runtime");
  if (component === undefined) throw Error("No runtime for " + target);
  const members = new Map([...await from.layer(component)].filter(([path]) => path.startsWith(base))); // detour-ok: path containment of a tar member
  const manifest = { ...release.runtime, shards: Object.fromEntries(Object.keys(shards).map(key => [key, { ...shards[key]!, layer: undefined }])) };
  members.set(base + "manifest.json", { data: json(manifest), executable: false });
  members.set(base + "release.json", { data: text, executable: false });
  lay(io, prefix, "runtime-" + target, { component: "runtime", target }, members);
}

async function layShard(io: ToolchainIO, prefix: string, from: Source, runtime: Runtime, key: string): Promise<void> {
  const shard = runtime.shards[key];
  if (shard?.layer === undefined) throw Error("the release has no layer for the shard " + key + " of " + runtime.target);
  const members = await from.layer(shard.layer), archive = members.get(runtimeDir(runtime.target) + shard.path);
  if (!archive || io.digest(archive.data) !== shard.sha256) throw Error("the layer of the shard " + key + " has another archive than release.json names");
  lay(io, prefix, "runtime-" + runtime.target + "-" + key, { component: "runtime", target: runtime.target }, members);
}

function remoteOf(ctx: ToolchainContext, config: { source?: Remote }): Remote {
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

/** Puts `from` at `to`, in place of what is there. */
function replace(io: ToolchainIO, from: string, to: string): void {
  io.mkdir(io.dirname(to));
  const old = io.exists(to) ? io.temp(to) : undefined;
  if (old !== undefined) io.rename(to, old);
  io.rename(from, to);
  if (old !== undefined) io.remove(old);
}

export async function toolchain(io: ToolchainIO, ctx: ToolchainContext, argv: readonly string[]): Promise<object> {
  const { home, cwd } = ctx;
  const { join } = io;
  const { file, config, pkg, project, version } = settings(io, home, cwd);
  const [op, ...rest] = argv;
  const fetches = op === "prepare" || op === "use" || op === "import";
  const a = new Args(rest, op === "import" ? ["--llvm-dev"] : fetches ? ["--all", "--llvm-dev"] : [], op === "prepare" ? ["--target"] : op === "import" ? ["--llvm"] : []);
  const root = join(home, "toolchains");
  const exe = io.platform === "win32" ? ".exe" : "";
  if (op === "list") {
    a.count(0);
    return { version, versions: io.dirs(root).sort() };
  }
  if (op === "pin") {
    a.count(0, 1);
    if (!io.exists(pkg)) throw Error("Missing package.json");
    const pin = segment(a.words[0] ?? version);
    project.lith = { ...project.lith, toolchain: pin };
    io.write(pkg, json(project));
    return { version: pin, path: pkg };
  }
  if (op === "verify") { a.count(0); return health(io, join(root, version), version); }
  if (!fetches) throw Error("Unknown toolchain operation");
  a.count(op === "prepare" ? 0 : 1);
  const target = segment(a.get("--target") ?? ctx.triple);
  // `use <version>@sha256:<digest>` also says which index the version's tag must name
  const [named, pinned, extra] = op === "use" ? a.words[0]!.split("@") : [version];
  if (extra !== undefined || (pinned !== undefined && !/^sha256:[a-f0-9]{64}$/.test(pinned))) throw Error("Invalid toolchain digest");
  const bundle = op === "import" ? io.resolve(cwd, a.words[0]!) : undefined;
  // The files of LLVM are not in a bundle. Without a network they are taken from this directory
  const llvm = a.has("--llvm") ? io.resolve(cwd, a.get("--llvm")!) : undefined;
  // A build fetches a shard when it needs it. A machine without a network has to get them all at once
  const all = bundle !== undefined || a.has("--all");
  const from = open(io, remoteOf(ctx, config), bundle);

  const requested = bundle ? undefined : segment(named!);
  const there = requested === undefined || pinned !== undefined ? undefined : health(io, join(root, requested), requested);
  // LITH_LLVM names one that is here already
  const groups = a.has("--llvm-dev") ? ["llvm", "llvm-dev"] as const : ctx.env("LITH_LLVM") ? [] as const : ["llvm"] as const;
  let v: string, prefix: string;
  if (there?.ok && there.targets.includes(ctx.triple) && groups.every(group => there.components.includes(group))) {
    v = requested!;
    prefix = there.prefix;
  } else {
    const found = await from.release(requested ?? "", ctx.triple, pinned), { release, text } = found;
    v = segment(release.version);
    prefix = join(root, v);
    if (requested !== undefined && v !== requested) throw Error("Unexpected toolchain version " + v);
    // It is put together beside its place, so that a prefix is whole or not there
    const temp = io.temp(join(home, "installing"));
    try {
      for (const component of release.components) if (component.name !== "runtime")
        lay(io, temp, component.name, { component: component.name, target: ctx.triple }, await from.layer(component));
      await layRuntime(io, temp, from, found);
      for (const group of groups) lay(io, temp, group, { component: group, target: ctx.triple }, await llvmMembers(io, release.llvm, ctx.triple, group, llvm));
      if (!io.exists(join(temp, "bin/lith" + exe))) throw Error("Incomplete toolchain " + v + " for " + ctx.triple);
      io.write(join(temp, RELEASE_FILE), text);
      replace(io, temp, prefix);
    } finally { io.remove(temp); }
  }
  if (target !== ctx.triple && !(there?.ok && there.targets.includes(target))) await layRuntime(io, prefix, from, await from.release(v, target));
  if (all) {
    const { runtime } = decodePacket(read(io, join(prefix, runtimeDir(target) + "release.json"))) as Release;
    for (const key of Object.keys(runtime.shards)) {
      const { path, layer } = runtime.shards[key]!;
      if (layer !== undefined && !io.exists(join(prefix, runtimeDir(target) + path))) await layShard(io, prefix, from, runtime, key);
    }
  }
  if (op === "use") {
    // The one on the PATH is the default version; it runs another when a project asks for it (host-native/src/dispatch.ts)
    const name = "lith" + exe, entry = join(home, "bin", name), temp = io.temp(entry);
    io.mkdir(join(home, "bin"));
    if (!io.link("../toolchains/" + v + "/bin/" + name, temp)) io.write(temp, io.read(join(prefix, "bin", name)), 0o755);
    replace(io, temp, entry);
    config.defaultToolchain = v;
    io.write(file, json(config));
  }
  return { version: v, target, prefix };
}

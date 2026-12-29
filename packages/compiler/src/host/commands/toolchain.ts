import { NAPI_TABLES } from "../../driver/toolchain/cas/layers.ts";
import { decodePacket } from "../cdp.ts";
import { Args } from "../../driver/commands/args.ts";
import { shardIndex } from "../../driver/toolchain/archive.ts";
import { flavorVariants, selectSlots, type Flavors, type Slot } from "../../driver/toolchain/cas/slots.ts";
import { HOST_ROLES, source, unpack, unpackMembers, type Remote, type SourceIO } from "./source.ts";

export interface ToolchainIO extends SourceIO {
  readonly join: (...parts: string[]) => string;
  readonly dirname: (path: string) => string;
  readonly resolve: (...parts: string[]) => string;
  exists(path: string): boolean;
  dirs(path: string): string[];
  size(path: string): number | undefined;
  mkdir(path: string): void;
  write(path: string, data: Uint8Array, mode?: number): void;
  chmod(path: string, mode: number): void;
  publish(cas: string, path: string): void;
}
export interface ToolchainContext {
  home: string;
  cwd: string;
  triple: string;
  env(name: string): string | undefined;
  /** Logical slots the project's link closure can reach (cli.ts analyzeProject); `metadata` reads the target metadata files. */
  runtimeNeeds(target: string, text: string, abi: string, metadata: (path: string) => Uint8Array | undefined): Promise<Set<string>>;
}

interface Shard extends Slot { path: string; sha256: string; size: number; symbols: string; symbolsSha256: string }
interface Manifest { lithVersion: string; shards: Record<string, Shard>; flavors: Flavors }

function segment(s: string): string {
  if (typeof s !== "string" || !/^[a-zA-Z0-9][\w.+-]*$/.test(s)) throw Error("Invalid toolchain version or target");
  return s;
}

function read(io: ToolchainIO, path: string): string { return new TextDecoder().decode(io.read(path)); }

export function settings(io: ToolchainIO, home: string, cwd: string) {
  const { join, dirname } = io;
  const file = join(home, "config.json");
  const config = (io.exists(file) ? decodePacket(read(io, file)) : {}) as { defaultToolchain?: string; default?: string; source?: Remote };
  let dir = cwd;
  while (!io.exists(join(dir, "package.json")) && !io.exists(join(dir, ".git")) && dir !== dirname(dir)) dir = dirname(dir);
  const pkg = join(dir, "package.json");
  const manifest = (path: string) => (io.exists(path) ? decodePacket(read(io, path)) : {}) as { lith?: { toolchain?: string } };
  // As the launcher chooses (lith-prebuild/dispatch.rs): the nearest pin, which may be above the package that `pin` writes to
  let pin: string | undefined;
  for (let at = cwd; ; at = dirname(at)) {
    pin = manifest(join(at, "package.json")).lith?.toolchain;
    if (pin !== undefined || at === dirname(at)) break;
  }
  return { file, config, pkg, project: manifest(pkg), version: segment(pin ?? config.defaultToolchain ?? config.default ?? "dev") };
}

/** What inspected programs are compiled with instead of the standard library; the file made last says that it is all there. */
const INSPECT_STD = "inspect-std", INSPECT_STD_LAST = "internal-system.d.ts";

type FileState = "ready" | "missing" | "corrupt";

function valid(io: ToolchainIO, path: string, shard: Shard): boolean {
  return io.size(path) === shard.size && io.digest(io.read(path)) === shard.sha256;
}

function inventory(dir: string, triple: string, text: string, abi: string): Manifest {
  for (const flavor of ["plain", "hot", "inspect"] as const) shardIndex(dir, triple, text, abi, flavor);
  return decodePacket(text) as Manifest;
}

/** `version`: what the prefix must be; undefined takes it as it is. */
export function health(io: ToolchainIO, prefix: string, version: string | undefined) {
  const root = io.join(prefix, "lib/lith");
  const targets: { target: string; allocator: FileState; inspectStd: { state: FileState; required: boolean }; shards: { slot: string; state: FileState; symbols: FileState; required: boolean }[] }[] = [];
  const stateOf = (path: string, ok: () => boolean): FileState => !io.exists(path) ? "missing" : ok() ? "ready" : "corrupt";
  for (const name of io.dirs(root)) {
    const dir = io.join(root, name);
    if (!io.exists(io.join(dir, "manifest.json"))) continue;
    const manifest = inventory(dir, name, read(io, io.join(dir, "manifest.json")), read(io, io.join(dir, "abi-manifest.json")));
    version ??= manifest.lithVersion;
    if (manifest.lithVersion !== version) throw Error("Unexpected toolchain version");
    // An inspect variant is optional however its plain slot is marked: the manifest's inspect flavor lists them.
    const inspect = flavorVariants(manifest.flavors, "inspect");
    const states = Object.keys(manifest.shards).map(slot => {
      const d = manifest.shards[slot]!;
      const path = io.join(dir, d.path);
      const symbols = io.join(dir, d.symbols);
      return { slot, state: stateOf(path, () => valid(io, path, d)),
        symbols: stateOf(symbols, () => io.digest(io.read(symbols)) === d.symbolsSha256), required: d.always && !inspect.has(slot) };
    });
    // The manifest records no hash for the allocator
    const allocator = io.join(dir, "lithalloc.o");
    const std = io.join(dir, INSPECT_STD, INSPECT_STD_LAST);
    const inspectStd = { state: stateOf(std, () => io.size(std) !== 0),
      required: manifest.flavors.inspect.add.some(key => states.some(s => s.slot === key && s.state === "ready")) };
    targets.push({ target: name, allocator: stateOf(allocator, () => io.size(allocator) !== 0), inspectStd, shards: states });
  }
  // Every link needs the allocator, and the closure reads every shard's symbol index, installed or not
  const ok = targets.length > 0 && targets.every(t => t.allocator === "ready" &&
    (t.inspectStd.state === "ready" || !t.inspectStd.required) &&
    t.shards.every(s => s.symbols === "ready" && (s.state === "ready" || (!s.required && s.state === "missing"))));
  return { version, prefix, targets, ok };
}

export async function toolchain(io: ToolchainIO, ctx: ToolchainContext, argv: readonly string[]): Promise<object> {
  const { home, cwd } = ctx;
  const { join, dirname } = io;
  const { file, config, pkg, project, version } = settings(io, home, cwd);
  const [op, ...rest] = argv;
  const a = new Args(rest, op === "prepare" ? ["--all"] : [], op === "prepare" ? ["--target"] : []);
  const root = join(home, "toolchains");
  const exe = io.platform === "win32" ? ".exe" : "";
  const write = (path: string, data: object): void => io.write(path, new TextEncoder().encode(JSON.stringify(data, null, 2) + "\n"));
  if (op === "list") {
    a.count(0);
    return { version, versions: io.dirs(root).sort() };
  }
  if (op === "pin") {
    a.count(0, 1);
    if (!io.exists(pkg)) throw Error("Missing package.json");
    const pin = segment(a.words[0] ?? version);
    project.lith = { ...project.lith, toolchain: pin };
    write(pkg, project);
    return { version: pin, path: pkg };
  }
  if (op === "verify") { a.count(0); return health(io, join(root, version), version); }
  if (!op || !["prepare", "use", "import"].includes(op)) throw Error("Unknown toolchain operation");
  a.count(op === "prepare" ? 0 : 1);
  const target = segment(a.get("--target") ?? ctx.triple);
  const requested = op === "use" ? segment(a.words[0]!) : version;
  const bundle = op === "import" ? io.resolve(cwd, a.words[0]!) : undefined;
  const installed = join(root, requested);
  function publish(path: string, bytes: Uint8Array, executable = false, hash = io.digest(bytes)): void {
    // A link shares its file's mode: the same bytes with and without the execute bit are two entries
    const cas = join(home, "cas/sha256", hash.slice(0, 2), hash + (executable ? "x" : ""));
    const mode = executable ? 0o555 : 0o444;
    io.mkdir(dirname(cas));
    if (!io.exists(cas) || io.digest(io.read(cas)) !== hash) io.write(cas, bytes, mode);
    else io.chmod(cas, mode); // a run killed between the write and the mode left the entry unusable
    if (io.platform === "win32" && io.exists(path)) {
      if (io.digest(io.read(path)) === hash) return;
      io.chmod(path, 0o666); // Windows refuses to rename over a read-only file
    }
    io.mkdir(dirname(path));
    io.publish(cas, path);
  }
  function activate(prefix: string): void {
    // What the PATH finds is the launcher, which chooses a version at each start, not the compiler of this one
    const entry = join(home, "bin/lith" + exe), launcher = join(prefix, "bin/lith-dispatch" + exe);
    if (!io.exists(entry)) {
      if (!io.exists(launcher)) throw Error("Toolchain " + requested + " has no launcher " + launcher);
      publish(entry, io.read(launcher), true);
    }
    config.defaultToolchain = requested;
    write(file, config);
  }
  if (op === "use" && io.exists(join(installed, "bin/lith" + exe)) && health(io, installed, requested).ok) {
    activate(installed);
    return { version: requested, path: installed };
  }
  const registry = ctx.env("LITH_REGISTRY");
  const remote = registry ? { kind: "oci", url: registry } : config.source;
  const layers = await source(io, remote, requested, target, bundle);
  const metadata = layers.find(l => l.role === "target-manifest");
  if (!metadata) throw Error("Missing target manifest for " + target);
  const base = "lib/lith/" + target + "/";
  const files = metadata.path ? new Map<string, Uint8Array>() : unpack(await metadata.read());
  if (metadata.path) {
    for (const layer of layers.filter(l => l.role === "target-manifest")) {
      // OCI layer paths are a release-format field: confine metadata to lib/lith/<target>/
      if (!layer.path?.startsWith(base) || files.has(layer.path.slice(base.length))) throw Error("Invalid target metadata"); // detour-ok: path containment of a release layer
      files.set(layer.path.slice(base.length), await layer.read()); // detour-ok: path containment of a release layer
    }
  }
  const manifest = files.get("manifest.json");
  const summary = files.get("abi-manifest.json");
  if (!manifest || !summary) throw Error("Missing manifest metadata");
  const decoder = new TextDecoder();
  const text = decoder.decode(manifest);
  const abi = decoder.decode(summary);
  const v = segment((decodePacket(text) as Manifest).lithVersion);
  if (!bundle && v !== requested) throw Error("Unexpected toolchain version");
  const prefix = join(root, v);
  const dir = join(prefix, "lib/lith", target);
  const { shards, flavors } = inventory(dir, target, text, abi);
  const all = a.has("--all") || bundle;
  const required = all || op === "use" ? [] : [...await ctx.runtimeNeeds(target, text, abi, path => files.get(path))];
  const keys = all ? Object.keys(shards) : [...new Set([...selectSlots(shards, flavors, [], "plain", required),
    ...selectSlots(shards, flavors, [], "hot", required)])];
  for (const key of keys) {
    const d = shards[key]!;
    if (d.path !== "shards/" + segment(key) + ".a" || !/^[a-f0-9]{64}$/.test(d.sha256)) throw Error("Invalid shard descriptor");
    const path = join(dir, d.path);
    if (valid(io, path, d)) continue;
    const cas = join(home, "cas/sha256", d.sha256.slice(0, 2), d.sha256);
    const layer = layers.find(l => l.role === "target-shard" && l.shard === key);
    const bytes = valid(io, cas, d) ? io.read(cas) : await layer?.read();
    if (!bytes || io.digest(bytes) !== d.sha256 || bytes.length !== d.size) throw Error("Missing or corrupt shard " + key);
    publish(path, bytes, false, d.sha256);
  }
  for (const layer of layers.filter(l => l.role === "target-allocator")) {
    if (layer.path !== base + "lithalloc.o") throw Error("Invalid allocator path");
    publish(join(prefix, layer.path), await layer.read());
  }
  // Only a complete installation has the inspected shards, and they are of no use without it
  if (all && flavors.inspect.add.length) {
    const layer = layers.find(l => l.role === "target-inspect-std");
    if (layer?.path !== base + INSPECT_STD + ".tar") throw Error("Missing " + INSPECT_STD + " for " + target);
    const members = unpack(await layer.read());
    const last = members.get(INSPECT_STD_LAST);
    if (!last) throw Error("Missing " + INSPECT_STD + "/" + INSPECT_STD_LAST);
    members.delete(INSPECT_STD_LAST);
    for (const [name, bytes] of members) publish(join(dir, INSPECT_STD, name), bytes);
    publish(join(dir, INSPECT_STD, INSPECT_STD_LAST), last);
  }
  for (const layer of layers.filter(l => HOST_ROLES.has(l.role))) {
    if (layer.path) {
      if (!/^(bin|lib|share)\//.test(layer.path) || layer.path.startsWith(base)) throw Error("Invalid host path " + layer.path); // detour-ok: path containment of a release layer
      publish(join(prefix, layer.path), await layer.read(), layer.executable);
      continue;
    }
    for (const [name, { data, executable }] of unpackMembers(await layer.read())) {
      if (!/^(bin|lib|share)\//.test(name) || name.startsWith("lib/lith/" + target + "/")) throw Error("Invalid host path " + name); // detour-ok: path containment of a tar member
      publish(join(prefix, name), data, executable);
    }
  }
  io.mkdir(dir);
  for (const table of NAPI_TABLES) {
    const path = "exports/" + table;
    const bytes = files.get(path);
    if (bytes) publish(join(dir, path), bytes);
  }
  io.write(join(dir, "abi-manifest.json"), summary);
  const licenses = files.get("licenses.json");
  if (licenses) io.write(join(dir, "licenses.json"), licenses);
  // Every shard's symbol index ships with the metadata: the link closure resolves over all of them.
  for (const key of Object.keys(shards)) {
    const d = shards[key]!;
    const symbols = files.get(d.symbols);
    if (!symbols || d.symbols !== "shards/" + key + ".symbols.bin" || io.digest(symbols) !== d.symbolsSha256)
      throw Error("Missing or corrupt symbol index " + d.symbols);
    io.mkdir(join(dir, "shards"));
    io.write(join(dir, d.symbols), symbols);
  }
  io.write(join(dir, "manifest.json"), manifest);
  if (op === "use") activate(prefix);
  return { version: v, target, prefix, shards: keys };
}

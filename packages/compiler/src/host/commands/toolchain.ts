import { decodePacket } from "../cdp.ts";
import { Args } from "../../driver/commands/args.ts";
import { llvmMembers } from "./llvm.ts";
import { json, lay, layShard, LISTS, read, remoteOf, runtimeDir, segment, settings, type Listed, type Source, type ToolchainContext, type ToolchainIO } from "./installed.ts";
import { open, type Release, type Runtime } from "./source.ts";

/** In a prefix: what the release says of itself, and beside it a list for each installed layer, `files/<name>.json`, with the hash and the size
 * of its files. A layer that comes later adds its own list, so installations that run at once do not write the same file. */
export const RELEASE_FILE = "share/lith/release.json";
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

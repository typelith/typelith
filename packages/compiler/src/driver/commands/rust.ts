// `lith init --rust`: a runtime of the project's own, with its code in Rust, once. Cargo stays the owner of its files: it makes the package, adds the dependency
// and resolves. What it has no command for is appended to its manifest, and put back if Cargo does not understand the project afterwards.
import { decodePacket, encodePacket } from "../../host/cdp.ts";
import type { CliHost } from "../cli-host.ts";
import { upward } from "./project.ts";

const REGISTRY = "registry+https://github.com/rust-lang/crates.io-index";

interface CargoPackage {
  readonly manifest_path: string;
  readonly dependencies: readonly { readonly name: string; readonly source: string | null }[];
  readonly targets: readonly { readonly name: string; readonly crate_types: readonly string[] }[];
}
interface Metadata {
  readonly packages: readonly CargoPackage[];
  readonly workspace_root: string;
  readonly target_directory: string;
}

/** What `lith init --rust` is going to do. */
export interface RustPlan {
  readonly steps: readonly string[];
  /** Files that are there already and get lines. */
  readonly changes: readonly string[];
  /** Gives the commands that come next. */
  readonly run: () => Promise<readonly string[]>;
}

const read = (host: CliHost, file: string): string => new TextDecoder().decode(host.readFileIfExists(file) ?? new Uint8Array());
/** Cargo and package.json spell a path in one way on every system. */
const slashes = (path: string): string => path.replaceAll("\\", "/");

function append(host: CliHost, file: string, text: string): void {
  const old = read(host, file);
  host.writeFile(file, old + (old === "" ? "" : old.endsWith("\n") ? "\n" : "\n\n") + text);
}

async function cargo(host: CliHost, cwd: string, ...args: string[]): Promise<string> {
  const { status, stdout, stderr } = await host.runTool("cargo", args, cwd);
  if (status !== 0) throw Error(`cargo ${args.join(" ")}: ${stderr.trim() || "exit " + status}`);
  return stdout;
}

/** A checkout has no published version of `typelith` to add. */
export async function planRust(host: CliHost, dir: string, version: string | undefined): Promise<RustPlan> {
  const { suite } = host.commands, toml = host.join(dir, "Cargo.toml"), json = host.join(dir, "package.json"), fresh = !host.exists(toml);
  // Where the package is going to be, for rustup chooses by directory
  await cargo(host, host.exists(dir) ? dir : host.cwd(), "--version").catch((e: unknown) => {
    throw Error("Cargo, which builds a native module, does not run here (https://rustup.rs installs it)\n" + String(e));
  });
  const steps: string[] = [], changes = new Set<string>(), work: (() => Promise<unknown> | void)[] = [];
  const step = (what: string, file: string | undefined, run: () => Promise<unknown> | void): void => {
    steps.push(what);
    if (file !== undefined && host.exists(file)) changes.add(file);
    work.push(run);
  };
  /** The package of `dir`. Cargo may spell the way to it otherwise, past a symbolic link. */
  const own = (m: Metadata): CargoPackage | undefined => m.packages.find(p =>
    slashes(p.manifest_path).endsWith("/" + suite.basename(dir) + "/Cargo.toml") && read(host, p.manifest_path) === read(host, toml));

  // Resolving dependencies could change Cargo.lock even on a dry run.
  const metadata = async (): Promise<Metadata> => decodePacket(await cargo(host, dir, "metadata", "--format-version", "1", "--no-deps")) as Metadata;
  const before = fresh ? undefined : await metadata(), pkg = before && own(before);
  // A new package becomes a member of the workspace above it. Cargo cannot be asked: a pattern there may name the folder that has no manifest yet
  const root = before?.workspace_root ?? upward(suite.dirname, dir).find(at => /^\[workspace\]/m.test(read(host, host.join(at, "Cargo.toml")))) ?? dir;
  if (!fresh && pkg === undefined) throw Error(toml + " is a workspace and no package. Name the folder of a package in it, which may be a new one: lith init <folder> --rust");
  const lock = read(host, host.join(root, "Cargo.lock")).replaceAll("\r\n", "\n");

  const base = suite.basename(dir).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "app", name = base.replaceAll("-", "_");
  const source = host.join(dir, "src", "lib.rs"), lib = pkg?.targets.find(t => !t.crate_types.includes("bin")), next = ["cargo build --release"];
  if (lib === undefined && !host.exists(source)) {
    next.push(`import { greet } from "lith:native:${name}";`);
    step("write src/lib.rs with a first function", source, () => {
      const { name: owner } = decodePacket(read(host, json)) as { name?: string };
      if (owner === undefined) throw Error("package.json has no name, by which the module knows who may import it");
      host.mkdirp(suite.dirname(source));
      host.writeFile(source, `lith::native_module!(name = "${name}", owner = "${owner}");

#[lith::export]
pub fn greet(name: String) -> String {
    format!("hello {name}")
}
`);
    });
  }
  if (fresh) step("cargo init --lib --name " + base, host.join(root, "Cargo.toml"), () => cargo(host, dir, "init", "--lib", "--vcs", "none", "--name", base));
  const isStatic = lib?.crate_types.includes("staticlib") === true;
  if (!isStatic) {
    if (lib !== undefined && lib.crate_types.join() !== "lib") throw Error(`${toml} builds ${lib.crate_types.join(", ")}. A native module needs "staticlib" in crate-type too: add it`);
    // Another crate may depend on one that was here before
    const types = lib === undefined ? '["staticlib"]' : '["lib", "staticlib"]';
    step(`add crate-type = ${types} to Cargo.toml`, toml, async () => {
      const old = read(host, toml);
      append(host, toml, `[lib]\ncrate-type = ${types}\n`);
      await metadata().catch((e: unknown) => {
        host.writeFile(toml, old);
        throw Error(`${toml} has a [lib] already: add crate-type = ${types} to it, and run the command again\n${String(e)}`);
      });
    });
  }
  const dependency = pkg?.dependencies.find(d => d.name === "typelith");
  // One with a path or from another registry was chosen on purpose
  if (dependency === undefined || (dependency.source === REGISTRY && version !== undefined && !lock.includes(`\nname = "typelith"\nversion = "${version}"\n`))) {
    if (version === undefined) throw Error("This lith is that of a checkout, to which no version of the crate typelith belongs. Add the dependency yourself, then run the command again");
    step("cargo add typelith@" + version, toml, () => cargo(host, dir, "add", "typelith@" + version));
  }

  // The runtime is compiled with the project, by the compiler and for the processors that programs are built for. The crate says which: they
  // belong to its version
  const settings = [host.join(root, ".cargo", "config.toml"), host.join(root, "rust-toolchain.toml")], given = settings.filter(file => host.exists(file));
  if (given.length < settings.length) step("write " + settings.filter(file => !host.exists(file)).map(file => suite.relative(root, file)).join(" and "), undefined, async () => {
    const all = decodePacket(await cargo(host, dir, "metadata", "--format-version", "1")) as { readonly packages: readonly { readonly name: string; readonly manifest_path: string }[] };
    const source = suite.dirname(all.packages.find(p => p.name === "typelith")!.manifest_path);
    for (const [i, from] of ["liblith.toml", "rust-toolchain.toml"].entries()) if (!host.exists(settings[i]!)) {
      host.mkdirp(suite.dirname(settings[i]!));
      host.writeFile(settings[i]!, read(host, host.join(source, from)));
    }
  });

  const archive = async (): Promise<string> => {
    const m = await metadata(), target = suite.relative(m.workspace_root, m.target_directory);
    // A directory of this machine alone does not belong into package.json
    const out = host.join(m.workspace_root, target.startsWith("..") ? "target" : target);
    return slashes(suite.relative(dir, out)) + `/release/lib${own(m)!.targets.find(t => t.crate_types.includes("staticlib"))!.name.replaceAll("-", "_")}.a`;
  };
  const libs = host.exists(json) ? [(decodePacket(read(host, json)) as { lith?: { lib?: string | string[] } }).lith?.lib ?? []].flat() : [];
  const known = isStatic ? await archive() : undefined;
  if (known === undefined || !libs.some(path => path.replace(/^\.\//, "") === known)) {
    step('name the archive of the module in "lith": { "lib" } of package.json', json, async () => {
      const text = read(host, json), all = decodePacket(text) as { lith?: object }, path = await archive();
      const changed = { ...all, lith: { ...all.lith, lib: libs.length === 0 ? path : [...libs, path] } };
      host.writeFile(json, encodePacket(changed, /^\{\r?\n([ \t]+)/.exec(text)?.[1] ?? 2) + (text.endsWith("\n") ? "\n" : ""));
    });
  }
  const ignore = host.join(root, ".gitignore");
  if (!/^\s*(?:\*\*)?\/?target\/?\s*$/m.test(read(host, ignore))) step("add /target/ to .gitignore", ignore, () => append(host, ignore, "/target/\n"));

  return { steps, changes: [...changes], run: async () => {
    for (const run of work) await run();
    return steps.length === 0 ? [] : next;
  } };
}

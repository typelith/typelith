// `lith init --rust`: a native module in Rust for a project, once. Cargo stays the owner of its files: it makes the package, adds the dependency
// and resolves. What it has no command for is appended to its manifest, and put back if Cargo does not understand the project afterwards. The last
// step gives the module a Tokio that starts no threads of its own (share/lith/tokio-*.patch, applied to the crate as Cargo has it). Everything
// works without that one, so whatever is in its way is said and left alone.
import { Sha256 } from "../../hir/shared/hash.ts";
import { decodePacket, encodePacket } from "../../host/cdp.ts";
import { applyDiff } from "../../util/unified-diff.ts";
import { compareVersions } from "../../util/version.ts";
import { compareUtf8 } from "../cache/tree-hash.ts";
import type { CliHost } from "../cli-host.ts";
import { upward } from "./project.ts";

/** The version that the patch of this toolchain fits. */
export const TOKIO_VERSION = "1.55.1";
const FOLDER = "third_party/tokio", MARK = "typelith.json";
const REGISTRY = "registry+https://github.com/rust-lang/crates.io-index";

interface CargoPackage {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly source: string | null;
  readonly manifest_path: string;
  readonly dependencies: readonly { readonly name: string; readonly req: string; readonly source: string | null }[];
  readonly targets: readonly { readonly name: string; readonly crate_types: readonly string[] }[];
}
interface Metadata {
  readonly packages: readonly CargoPackage[];
  readonly workspace_members: readonly string[];
  readonly workspace_root: string;
  readonly target_directory: string;
}

/** What `lith init --rust` is going to do. */
export interface RustPlan {
  readonly steps: readonly string[];
  /** Files that are there already and get lines. */
  readonly changes: readonly string[];
  readonly run: () => Promise<{ readonly skipped?: string; readonly next: readonly string[] }>;
}

/** Cargo refuses, or something of the user is in the way. */
class Stop extends Error {}

const read = (host: CliHost, file: string): string => new TextDecoder().decode(host.readFileIfExists(file) ?? new Uint8Array());
/** Cargo and package.json spell a path in one way on every system. */
const slashes = (path: string): string => path.replaceAll("\\", "/");

function append(host: CliHost, file: string, text: string): void {
  const old = read(host, file);
  host.writeFile(file, old + (old === "" ? "" : old.endsWith("\n") ? "\n" : "\n\n") + text);
}

async function cargo(host: CliHost, cwd: string, ...args: string[]): Promise<string> {
  const { status, stdout, stderr } = await host.runTool("cargo", args, cwd);
  if (status !== 0) throw new Stop(`cargo ${args.join(" ")}: ${stderr.trim() || "exit " + status}`);
  return stdout;
}
const metadata = async (host: CliHost, cwd: string, ...more: string[]): Promise<Metadata> =>
  decodePacket(await cargo(host, cwd, "metadata", "--format-version", "1", ...more)) as Metadata;

/** Reads everything that decides what is to be done, and changes nothing. `version`: of the crate `typelith` for this toolchain, which a
 * checkout does not have. `patch`: the text of the patch, if this toolchain has it. */
export async function planRust(host: CliHost, dir: string, version: string | undefined, patch: string | undefined): Promise<RustPlan> {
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

  const before = fresh ? undefined : await metadata(host, dir, "--no-deps"), pkg = before && own(before);
  // A new package becomes a member of the workspace above it. Cargo cannot be asked: a pattern there may name the folder that has no manifest yet
  const root = before?.workspace_root ?? upward(suite.dirname, dir).find(at => /^\[workspace\]/m.test(read(host, host.join(at, "Cargo.toml")))) ?? dir;
  if (!fresh && pkg === undefined) throw Error(toml + " is a workspace and no package. Name the folder of a package in it, which may be a new one: lith init <folder> --rust");
  // Cargo.lock says what the project uses only until this command brings a Tokio in; then it is the newest there was
  const lock = read(host, host.join(root, "Cargo.lock")).replaceAll("\r\n", "\n"), chosen = lock.includes('\nname = "tokio"\n');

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
      await metadata(host, dir, "--no-deps").catch((e: unknown) => {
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

  const archive = async (): Promise<string> => {
    const m = await metadata(host, dir, "--no-deps"), target = suite.relative(m.workspace_root, m.target_directory);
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

  let skipped: string | undefined = patch === undefined ? "this lith came without its patch for Tokio" : undefined;
  if (patch !== undefined) {
    const copy = copyIn(host, root, patch), manifest = host.join(root, "Cargo.toml");
    skipped = copy.obstacle;
    if (skipped === undefined && !(copy.current && await otherTokio(host, root).then(other => other === undefined, () => false))) {
      step(`put Tokio ${TOKIO_VERSION} with the patch of Typelith into ${FOLDER} and name it in ${root === dir ? "Cargo.toml" : manifest}, so that the module runs on the threads of the program (left out if something else decides on Tokio)`,
        copy.ours ? undefined : manifest, async () => {
          try {
            await carry(host, (await metadata(host, dir, "--no-deps")).workspace_root, patch, chosen);
          } catch (error) {
            if (!(error instanceof Stop)) throw error;
            skipped = error.message;
          }
        });
    }
  }
  return { steps, changes: [...changes], run: async () => {
    for (const run of work) await run();
    return { next: steps.length === 0 ? [] : next, ...(skipped === undefined ? {} : { skipped: "Tokio stays as it is, and the module starts threads of its own: " + skipped }) };
  } };
}

const tokioOf = (m: Metadata): readonly CargoPackage[] => m.packages.filter(p => p.name === "tokio" && p.version.startsWith("1."));

/** What the packages of `root` are built with, if not with our Tokio. */
async function otherTokio(host: CliHost, root: string): Promise<string | undefined> {
  const m = await metadata(host, root), other = tokioOf(m).find(p => p.source !== null || !slashes(p.manifest_path).endsWith(`/${FOLDER}/Cargo.toml`));
  if (other === undefined) return undefined;
  const pins = m.packages.flatMap(p => p.dependencies.filter(d => d.name === "tokio" && !d.req.startsWith("^")).map(d => `${p.name} ${p.version} asks for ${d.req}`));
  return `Cargo takes ${other.version}${pins.length > 0 ? ", because " + pins.join(", ") : ""}`;
}

function filesIn(host: CliHost, dir: string, at = ""): string[] {
  const { children, isDirectory } = host.commands.suite;
  return children(host.join(dir, at)).flatMap(name => isDirectory(host.join(dir, at, name)) ? filesIn(host, dir, at + name + "/") : [at + name]);
}

/** Of the files as Git may give them back: with other ends of lines on Windows. */
function hash(host: CliHost, folder: string): string {
  const sum = new Sha256();
  for (const file of filesIn(host, folder).filter(file => file !== MARK).sort(compareUtf8)) {
    const text = read(host, host.join(folder, file)).replaceAll("\r\n", "\n");
    sum.updateUtf8(file + "\0" + text.length + "\0" + text);
  }
  return sum.digestHex();
}
const patchHash = (patch: string): string => new Sha256().updateUtf8(patch).digestHex();

/** Whether the folder in `root` is from this command, is that of `patch`, and why it may not be written over. */
function copyIn(host: CliHost, root: string, patch: string): { ours: boolean; current: boolean; obstacle?: string } {
  const folder = host.join(root, FOLDER), text = read(host, host.join(folder, MARK));
  if (text === "") return { ours: false, current: false, ...(host.exists(folder) ? { obstacle: folder + " is there, and not from lith init" } : {}) };
  const mark = decodePacket(text) as { patch: string; files: string }, current = mark.patch === patchHash(patch);
  return { ours: true, current, ...(current || mark.files === hash(host, folder) ? {}
    : { obstacle: `${folder} was changed since lith init wrote it, and is not renewed. Without the folder and its entry in Cargo.toml the command makes both again` }) };
}

/** Where Cargo has the crate of crates.io, compared with its checksum. Asked in a package of its own, because that of the user may have ours. */
export async function stockTokio(host: CliHost, cwd: string): Promise<string> {
  const temp = host.makeTempDir("lith-tokio-");
  try {
    host.mkdirp(host.join(temp, "src"));
    host.writeFile(host.join(temp, "src", "lib.rs"), "");
    host.writeFile(host.join(temp, "Cargo.toml"), `[package]\nname = "lith-tokio"\nversion = "0.0.0"\n[dependencies]\ntokio = "=${TOKIO_VERSION}"\n[workspace]\n`);
    const [tokio] = tokioOf(await metadata(host, cwd, "--manifest-path", host.join(temp, "Cargo.toml")));
    return host.commands.suite.dirname(tokio!.manifest_path);
  } finally { host.removeDir(temp); }
}

/** Writes what the patched crate is built from, and its licence, into `folder`. */
async function write(host: CliHost, folder: string, patch: string, cwd: string): Promise<void> {
  const from = await stockTokio(host, cwd), changed = applyDiff(patch, path => read(host, host.join(from, path)));
  for (const file of new Set([...filesIn(host, from, "src/"), "Cargo.toml", "LICENSE", ...changed.keys()])) {
    const to = host.join(folder, file);
    host.mkdirp(host.commands.suite.dirname(to));
    host.writeFile(to, changed.get(file) ?? host.readFile(host.join(from, file)));
  }
  host.writeFile(host.join(folder, MARK), encodePacket({
    about: `Tokio ${TOKIO_VERSION} of crates.io (MIT, see LICENSE) with the patch of Typelith for native modules, written by \`lith init --rust\`, which renews it as long as nobody changes it. Commit it with the project.`,
    patch: patchHash(patch), files: hash(host, folder) }, 2) + "\n");
}

/** Gives the workspace the patched Tokio, or leaves it as it was. `chosen`: Cargo.lock had a Tokio before, which is not to become an older one. */
async function carry(host: CliHost, root: string, patch: string, chosen: boolean): Promise<void> {
  const { manager } = host.commands, toml = host.join(root, "Cargo.toml"), folder = host.join(root, FOLDER), old = manager.temp(folder);
  const { ours, obstacle } = copyIn(host, root, patch);
  if (obstacle !== undefined) throw new Stop(obstacle);
  for (const { version, source, manifest_path } of ours ? [] : tokioOf(await metadata(host, root))) {
    if (source !== REGISTRY) throw new Stop(`Cargo takes Tokio ${version} from ${source ?? manifest_path}, as this project says`);
    if (chosen && (compareVersions(version, TOKIO_VERSION) ?? 0) > 0) throw new Stop(`Cargo.lock has Tokio ${version}, and the patch of this toolchain fits ${TOKIO_VERSION}`);
  }
  const before = [toml, host.join(root, "Cargo.lock")].map(file => [file, host.readFile(file)] as const);
  if (ours) manager.rename(folder, old);
  try {
    await write(host, folder, patch, root);
    // A table of its own also goes beside a [patch.crates-io] with other crates
    if (!ours) append(host, toml, `# Tokio on the threads of the program: ${FOLDER}/${MARK}\n[patch.crates-io.tokio]\npath = "${FOLDER}"\n`);
    await cargo(host, root, "update", "-p", "tokio", "--precise", TOKIO_VERSION);
    const isMember = (m: Metadata): boolean => tokioOf(m).some(p => m.workspace_members.includes(p.id));
    if (isMember(await metadata(host, root))) {
      host.writeFile(toml, read(host, toml).replace(/^\[workspace\].*$/m, `$&\nexclude = ["${FOLDER}"]`));
      if (await metadata(host, root).then(isMember, () => true)) {
        throw new Stop(`a pattern in members of ${toml} takes ${FOLDER} for a package of the workspace: add exclude = ["${FOLDER}"] to [workspace], and run the command again`);
      }
    }
    const other = await otherTokio(host, root);
    if (other !== undefined) throw new Stop(other);
  } catch (error) {
    manager.remove(folder);
    if (ours) manager.rename(old, folder);
    for (const [file, bytes] of before) host.writeFile(file, bytes);
    throw error;
  }
  manager.remove(old);
}

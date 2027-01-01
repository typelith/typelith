import { decodePacket, encodePacket } from "../../host/cdp.ts";
import type { CliHost, CommandServices } from "../cli-host.ts";
import { Args, UsageError } from "./args.ts";
import { packagesOf, scaffold, upward, type Template } from "./project.ts";
import { planRust, TOKIO_VERSION } from "./rust.ts";
import { Tier0Store } from "../cache/store.ts";
import { writeEditorTypes } from "../project/editor-types.ts";
import { rustTriple } from "../project/prefix.ts";
import { clangOf, missingLinkMessage, missingLinkPackages } from "../toolchain/toolchain.ts";
import { settings, type ToolchainIO } from "../../host/commands/installed.ts";
import { health, RELEASE_FILE, toolchain } from "../../host/commands/toolchain.ts";
import { fittingVersion } from "../../host/commands/npm.ts";
import { runSuite, type SuiteIO, type SuiteResult } from "../../host/commands/suite.ts";
import { manageCache, type CacheIO } from "../../host/commands/cache.ts";

export interface CommandIO {
  readonly suite: SuiteIO;
  readonly cache: CacheIO;
  readonly manager: ToolchainIO;
  readonly delimiter: string;
  readonly prefix?: string | undefined;
  homedir(): string;
  templates(): Record<string, Template>;
  lstat(path: string): { isSymbolicLink(): boolean } | undefined;
  create(path: string, text: string): void;
}

/** The version of the installed toolchain that runs; a compiler in a checkout has none. */
function toolchainVersion(host: CliHost): string {
  const { manager, prefix = host.env("LITH_HOME") } = host.commands, file = prefix === undefined ? undefined : manager.join(prefix, RELEASE_FILE);
  return file !== undefined && manager.exists(file) ? (decodePacket(new TextDecoder().decode(manager.read(file))) as { version: string }).version : "dev";
}

/** The versions of `names` that a new project asks npm for, and what to say when npm could not be asked. */
async function npmVersions(host: CliHost, names: readonly string[]): Promise<{ versions: Record<string, string>; note?: string }> {
  if (names.length === 0) return { versions: {} };
  const toolchain = toolchainVersion(host), all = (version: string): Record<string, string> => Object.fromEntries(names.map(name => [name, version]));
  let version: string | undefined;
  try {
    version = await fittingVersion(names, toolchain, host.env("NPM_CONFIG_REGISTRY"));
  } catch (error) {
    return { versions: all("latest"),
      note: "npm could not be asked for the versions that fit this toolchain (" + (error instanceof Error ? error.message : String(error)) + "): package.json says latest" };
  }
  if (version === undefined) throw Error("No version of " + names.join(" and ") + " at npm fits lith " + toolchain + ". Update the toolchain: lith toolchain use <version>");
  return { versions: all(version) };
}

interface InitResult {
  readonly dir: string;
  readonly template?: string;
  /** The files it made, or would make. */
  readonly files: string[];
  readonly steps?: readonly string[];
  readonly skipped?: string;
  readonly next?: string;
  readonly note?: string;
  readonly status?: number;
}

async function init(host: CliHost, argv: string[]): Promise<InitResult> {
  const io = host.commands, { resolve, join, existsSync } = io.suite;
  const a = new Args(argv, ["--rust", "--dry-run", "--yes"], ["--template"]);
  a.count(0, 1);
  const dir = resolve(host.cwd(), a.words[0] ?? "."), dry = a.has("--dry-run");
  if (!a.has("--rust")) return newProject(host, a, dir, dry);
  const version = toolchainVersion(host), prefix = io.prefix ?? host.env("LITH_HOME");
  const patch = prefix === undefined ? undefined : host.readFileIfExists(join(prefix, "share/lith/tokio-" + TOKIO_VERSION + ".patch"));
  const isNew = !existsSync(join(dir, "package.json"));
  const { steps, changes, run } = await planRust(host, dir, version === "dev" ? undefined : version, patch && new TextDecoder().decode(patch));
  const project = isNew ? await newProject(host, a, dir, true) : { dir, files: [] };
  if (dry) return { ...project, steps, note: "Nothing was changed" };
  if (changes.length > 0 && !a.has("--yes")) {
    return { ...project, steps, status: 1, note: "Nothing was changed. These files are there already and would be changed: " + changes.join(", ") + ". Run the command again with --yes" };
  }
  if (isNew) await newProject(host, a, dir, false);
  const { skipped, next } = await run();
  const after = [...(project.next === undefined ? [] : [project.next]), ...next].join("\n");
  return { ...project, steps, ...(skipped === undefined ? {} : { skipped }), ...(after === "" ? {} : { next: after }) };
}

/** For people. With --json the result itself is the output. */
function initText({ dir, template, files, steps = [], skipped, next, note }: InitResult): string {
  const block = (title: string, lines: readonly string[]): string => lines.length === 0 ? "" : title + "\n" + lines.map(line => "  " + line + "\n").join("");
  return block(dir + (template === undefined ? "" : " (template " + template + ")"), files) + block("Rust", steps)
    + (files.length + steps.length === 0 ? "Nothing to do\n" : "") + block("Next", next?.split("\n") ?? [])
    + (note === undefined ? "" : note + "\n") + (skipped === undefined ? "" : "Skipped: " + skipped + "\n");
}

/** The npm project, or in one that is there the debug configuration alone. */
async function newProject(host: CliHost, a: Args, dir: string, dry: boolean): Promise<InitResult> {
  const io = host.commands, { basename, dirname, join, existsSync } = io.suite;
  const template = a.get("--template") ?? "cli";
  const templates = io.templates();
  if (!Object.hasOwn(templates, template)) throw Error("Unknown template " + template);
  const chosen = templates[template]!;
  const generated = scaffold(basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "app", chosen);
  const editorOnly = !a.has("--template") && existsSync(join(dir, "package.json"));
  const installed = (name: string): boolean => upward(dirname, dir).some(at => existsSync(join(at, "node_modules", name, "package.json")));
  const lacking = editorOnly ? [] : packagesOf(chosen).filter(name => !installed(name));
  const { versions, note } = await npmVersions(host, lacking);
  if (lacking.length > 0) {
    const pkg = generated["package.json"] as { dependencies?: Record<string, string> };
    pkg.dependencies = { ...pkg.dependencies, ...versions };
  }
  const files: Record<string, string | object> = editorOnly ? { ".vscode/launch.json": generated[".vscode/launch.json"]! } : generated;
  for (const name of Object.keys(files)) {
    if (io.lstat(join(dir, name))) throw Error("Already exists " + name);
  }
  const result = { dir, template, files: Object.keys(files), ...(lacking.length > 0 ? { next: "npm install" } : {}), ...(note === undefined ? {} : { note }) };
  if (dry) return result;
  for (const folder of ["src", ".vscode"]) {
    const path = join(dir, folder);
    if (io.lstat(path)?.isSymbolicLink()) throw Error("Refusing symlink " + folder);
    if (!editorOnly || folder === ".vscode") io.manager.mkdir(path);
  }
  for (const name of Object.keys(files)) {
    const content = files[name]!;
    const text = typeof content === "string" ? content : encodePacket(content, 2) + "\n";
    io.create(join(dir, name), text);
  }
  if (!editorOnly) writeEditorTypes(host, dir, host.stdRoot);
  return result;
}

async function manage(host: CliHost, command: string, argv: string[], services: CommandServices): Promise<object> {
  const io = host.commands;
  const { manager } = io;
  const { join, resolve } = manager;
  const home = host.env("LITH_DATA_DIR") ?? join(io.homedir(), ".lith");
  const cache = (args: string[]) => manageCache(io.cache, new Tier0Store(host, host.defaultCacheDir(), false).root, args);
  if (command === "cache") return cache(argv);
  const cwd = host.cwd();
  if (command === "toolchain") return toolchain(manager, {
    home, cwd, env: host.env, triple: rustTriple(host.platform, host.arch),
  }, argv);
  new Args(argv, [], []).count(0);
  const { version, chosen } = settings(manager, home, cwd);
  const prefix = io.prefix ?? host.env("LITH_HOME") ?? join(home, "toolchains", version);
  // A dispatching `lith` says which version it chose; LITH_HOME alone is the caller's choice, whatever is pinned
  const asked = host.env("LITH_HOME") && !host.env("LITH_TOOLCHAIN");
  // A compiler in a prefix of its own, such as an unpacked archive, is held to a version only when one was chosen
  const installation = health(manager, prefix, asked ? undefined : io.prefix ? chosen : version);
  const bin = join(home, "bin");
  const exe = host.platform === "win32" ? ".exe" : "";
  // Windows names one directory in any case and with either separator
  const same = (p: string): string => host.platform === "win32" ? resolve(p).replaceAll("\\", "/").toLowerCase() : resolve(p);
  const onPath = (host.env("PATH") ?? "").split(io.delimiter).some(p => [bin, join(prefix, "bin")].some(dir => same(p) === same(dir) && manager.exists(join(dir, "lith" + exe))));
  const clang = clangOf(host, prefix);
  const tool = manager.exists(clang) ? clang : "clang";
  const linker = host.run(tool, ["--version"]);
  let llvm: string | null = null;
  try { llvm = host.libllvm; } catch { /* no libLLVM: null says it */ }
  const missing = host.platform === "linux" && linker.status === 0 ? await missingLinkPackages(async arg => host.run(tool, [arg]).stdout) : [];
  return { onPath, installation, linker: linker.stdout.split("\n")[0] ?? null, llvm, ...(missing.length > 0 ? { problem: missingLinkMessage(missing) } : {}), cache: cache(["status"]),
    ok: onPath && installation.ok && linker.status === 0 && llvm !== null && missing.length === 0 };
}

export function resultPacket(command: string | undefined, status: number, result: unknown): string {
  return encodePacket({ schemaVersion: 1, command, status, result });
}

export async function runCommand(host: CliHost, command: string, rest: string[], json: boolean,
  services: CommandServices): Promise<number | undefined> {
  if (!["init", "test", "bench", "cache", "doctor", "toolchain"].includes(command)) return undefined;
  try {
    if (command === "test" || command === "bench") {
      const report = (result: SuiteResult): void => {
        if (json) host.stdout(resultPacket(command, result.status, result) + "\n");
        else if (command === "bench" && !result.status) host.stdout(encodePacket(result, 2) + "\n");
        else {
          host.stdout(result.stdout ?? "");
          host.stderr(result.stderr ?? "");
        }
      };
      const result = await runSuite(host.commands.suite, host, command, rest, (args, build) => services.compile(args, build), report, !json);
      return result.status;
    }
    const result = command === "init" ? await init(host, rest) : await manage(host, command, rest, services);
    const data = result as { status?: number; ok?: boolean };
    const status = data.status ?? (data.ok === false ? 1 : 0);
    if (json) host.stdout(resultPacket(command, status, result) + "\n");
    else host.stdout(command === "init" ? initText(result as InitResult) : encodePacket(result, 2) + "\n");
    return status;
  } catch (e) {
    if (json) throw e;
    const error = e as { exitCode?: number; message?: string };
    const status = error.exitCode ?? (e instanceof UsageError ? 2 : 1);
    const message = error.message ?? String(e);
    host.stderr("lith " + command + "  " + message + "\n");
    return status;
  }
}

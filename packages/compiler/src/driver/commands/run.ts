import { encodePacket } from "../../host/cdp.ts";
import type { CliHost, CommandServices } from "../cli.ts";
import { Args, UsageError } from "./args.ts";
import { packagesOf, scaffold, type Template } from "./project.ts";
import { Tier0Store } from "../cache/store.ts";
import { writeEditorTypes } from "../project/editor-types.ts";
import { llvmClang, rustTriple } from "../project/prefix.ts";
import { missingLinkMessage, missingLinkPackages } from "../toolchain/toolchain.ts";
import { settings, health, toolchain, type ToolchainIO } from "../../host/commands/toolchain.ts";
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

function init(host: CliHost, argv: string[]) {
  const io = host.commands;
  const { resolve, basename, dirname, join, existsSync } = io.suite;
  const a = new Args(argv, [], ["--template"]);
  a.count(0, 1);
  const dir = resolve(host.cwd(), a.words[0] ?? ".");
  const template = a.get("--template") ?? "cli";
  const templates = io.templates();
  if (!Object.hasOwn(templates, template)) throw Error("Unknown template " + template);
  const generated = scaffold(basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "app", templates[template]!);
  const editorOnly = !a.has("--template") && existsSync(join(dir, "package.json"));
  const installed = (name: string): boolean => {
    for (let at = dir; ; at = dirname(at)) {
      if (existsSync(join(at, "node_modules", name, "package.json"))) return true;
      if (at === dirname(at)) return false;
    }
  };
  const lacking = editorOnly ? [] : packagesOf(templates[template]!).filter(name => !installed(name));
  if (lacking.length > 0) throw Error("The template " + template + " needs " + lacking.join(" and ") + ", which " + (lacking.length > 1 ? "are" : "is") + " not on npm yet: create the project inside a checkout of https://github.com/typelith/typelith, after `pnpm install`");
  const files: Record<string, string | object> = editorOnly ? { ".vscode/launch.json": generated[".vscode/launch.json"]! } : generated;
  for (const name of Object.keys(files)) {
    if (io.lstat(join(dir, name))) throw Error("Already exists " + name);
  }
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
  return { dir, template, files: Object.keys(files) };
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
  const clang = llvmClang(host) ?? join(prefix, "bin", "clang" + exe);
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
    const result = command === "init" ? init(host, rest) : await manage(host, command, rest, services);
    const data = result as { status?: number; ok?: boolean };
    const status = data.status ?? (data.ok === false ? 1 : 0);
    if (json) host.stdout(resultPacket(command, status, result) + "\n");
    else host.stdout(encodePacket(result, 2) + "\n");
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

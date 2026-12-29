import { encodePacket } from "../../host/cdp.ts";
import type { CliHost, CommandServices } from "../cli.ts";
import { Args, UsageError } from "./args.ts";
import { scaffold, type Template } from "./project.ts";
import { Tier0Store } from "../cache/store.ts";
import { rustTriple } from "../project/prefix.ts";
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

function init(io: CommandIO, cwd: string, argv: string[]) {
  const { resolve, basename, join, existsSync } = io.suite;
  const a = new Args(argv, [], ["--template"]);
  a.count(0, 1);
  const dir = resolve(cwd, a.words[0] ?? ".");
  const template = a.get("--template") ?? "cli";
  const templates = io.templates();
  if (!Object.hasOwn(templates, template)) throw Error("Unknown template " + template);
  const generated = scaffold(basename(dir).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "app", templates[template]!);
  const editorOnly = !a.has("--template") && existsSync(join(dir, "package.json"));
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
  return { dir, template, files: Object.keys(files) };
}

async function manage(host: CliHost, command: string, argv: string[], services: CommandServices): Promise<object> {
  const io = host.commands;
  const { manager } = io;
  const { join, resolve } = manager;
  const home = host.env("LITH_DATA_DIR") ?? join(io.homedir(), ".lith");
  const cache = (args: string[]) => manageCache(io.cache, home, new Tier0Store(host, host.defaultCacheDir(), false).root, args);
  if (command === "cache") return cache(argv);
  const cwd = host.cwd();
  if (command === "toolchain") return toolchain(manager, {
    home, cwd, env: host.env, triple: rustTriple(host.platform, host.arch),
    runtimeNeeds: (target, text, abi, metadata) => services.runtimeNeeds(target, text, abi, metadata),
  }, argv);
  new Args(argv, [], []).count(0);
  const { version } = settings(manager, home, cwd);
  const prefix = io.prefix ?? host.env("LITH_HOME") ?? join(home, "toolchains", version);
  // A dispatching `lith` says which version it chose; LITH_HOME alone is the caller's choice, whatever is pinned
  const asked = host.env("LITH_HOME") && !host.env("LITH_TOOLCHAIN");
  const installation = health(manager, prefix, asked ? undefined : version);
  const bin = join(home, "bin");
  const exe = host.platform === "win32" ? ".exe" : "";
  // Windows names one directory in any case and with either separator
  const same = (p: string): string => host.platform === "win32" ? resolve(p).replaceAll("\\", "/").toLowerCase() : resolve(p);
  const onPath = (host.env("PATH") ?? "").split(io.delimiter).some(p => same(p) === same(bin)) && manager.exists(join(bin, "lith" + exe));
  const clang = join(prefix, "bin", "clang" + exe);
  const linker = host.run(manager.exists(clang) ? clang : "clang", ["--version"]);
  return { onPath, installation, linker: linker.stdout.split("\n")[0] ?? null, cache: cache(["status"]),
    ok: onPath && installation.ok && linker.status === 0 };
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
    const result = command === "init" ? init(host.commands, host.cwd(), rest) : await manage(host, command, rest, services);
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

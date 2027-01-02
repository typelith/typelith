// @typelith/compiler/driver command line: `lith build | run | watch | check`.
// Argument parsing, command orchestration, diagnostic output, exit codes, the separate MacroWorker isolate, `package.json` `"lith"` configuration,
// and `watch --run` incremental hot swap and timing (LITH_TIMING=1) live here. All host differences go through CliHost.
//
// Exit codes: 0 success; 1 compile failure (diagnostics, ICE, LLVM, link); 2 usage error or a capability that does not exist yet.
// After a successful build, `run` returns the program's own exit code.

import { resultPacket, runCommand } from "./commands/run.ts";
import { resolveRawDiag } from "../fe/diag.ts";
import type { FrontendDiag } from "../fe/index.ts";
import { editsOf } from "./watch/watch-paths.ts";
import { factsRequest, formatEscape } from "./commands/facts.ts";
import type { SourceReads } from "./cache/program.ts";
import type { PluginCommand } from "./project/lith-config.ts";
import { dispatchPluginCommand } from "./project/plugin-command.ts";
import { BackendStageError } from "./pipeline.ts";
import { explain } from "./commands/project.ts";
import { encodePacket } from "../host/cdp.ts";
import { inspectOrOffline } from "./commands/record-cli.ts";
import { BindgenUsageError, runBindgen } from "../bindgen/cli.ts";
import { IrError } from "../bindgen/ir.ts";
import { USAGE, parseArgs, str, rejectUnavailable, type FactsCollector, type CommandResult } from "./commands/build-args.ts";
import { UsageError } from "./commands/args.ts";
import { CompileFailure } from "./frontend.ts";
import type { CliHost } from "./cli-host.ts";
import { buildOrRun, failureText, runProgram, targetOf, type Parts } from "./build.ts";
import { finishApkBuild, javaParts, weaveBundle } from "./packaging/apk.ts";
import { firstBuild, runWatchLoop } from "./watch/loop.ts";
export { USAGE, parseArgs } from "./commands/build-args.ts";
export { sourceDirsOf, watchedDirsOf, isMissingCandidateChange, isIgnoredWatchPath, isRelevantDependencyChange, isRelevantWatchChange } from "./watch/watch-paths.ts";

const PARTS: Parts = { first: firstBuild, loop: runWatchLoop, finishApk: finishApkBuild, weaveBundle, javaParts };

/** `lith inspect facts --escape …` (commands/facts.ts): a release build to .ll with the fate log, then the report. */
async function inspectFacts(host: CliHost, argv: readonly string[], json: boolean, timing: Map<string, number>): Promise<number> {
  let request;
  try { request = factsRequest(argv); } catch (e) { throw new UsageError((e as Error).message); }
  const p = parseArgs(["build", ...request.build]);
  p.flags.set("--release", true);
  p.flags.set("--emit", "ll");
  const temp = str(p, "-o") === undefined ? host.makeTempDir("lith-facts-") : undefined;
  if (temp !== undefined) p.flags.set("-o", temp);
  if (json) p.flags.set("--json", true);
  rejectUnavailable(p);
  const facts: FactsCollector = {};
  p.facts = facts;
  const result: CommandResult = { diagnostics: [] };
  p.result = result;
  try {
    let code: number;
    try {
      code = await buildOrRun(host, p, timing, PARTS);
    } catch (e) {
      if (!json || !(e instanceof CompileFailure) || !result.diagnostics.length) throw e;
      code = 1;
    }
    if (code !== 0 || facts.report === undefined) {
      if (json) host.stdout(resultPacket("inspect", code || 1, { diagnostics: result.diagnostics.map(d => diagnostic(host, d)) }) + "\n");
      return code || 1;
    }
    const report = facts.report();
    host.stdout((json ? resultPacket("inspect", 0, report) : formatEscape(report)) + "\n");
    return 0;
  } finally {
    if (temp !== undefined) host.removeDir(temp);
  }
}

function diagnostic(host: CliHost, d: FrontendDiag): object {
  const bytes = d.utf8End > d.utf8Pos ? host.readFileIfExists(d.file) : undefined;
  const end = bytes ? resolveRawDiag({ ...d, utf8Pos: d.utf8End }, undefined, bytes) : d;
  return { code: d.code, severity: d.severity ?? "error", file: d.file, message: d.message,
    span: { line: d.line, col: d.col, endLine: end.line, endCol: end.col } };
}

/** Command line entry: returns the exit code (does not call process.exit; the host decides). */
export async function runCli(host: CliHost, argv: readonly string[], command?: PluginCommand, sources?: SourceReads): Promise<number> {
  let structured = false;
  const own = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
  const timing = new Map<string, number>();
  try {
    // a dependency's `lith <command>` ("lith": { "commands" }): the same dispatch and the same program on every host; its
    // arguments (`--help` included) are its own
    const plugin = await dispatchPluginCommand(host, argv, (args, files, cmd) => runCli(host, args, cmd, files), runProgram);
    if (plugin !== undefined) return plugin;
    if (argv[0] === "bindgen") {
      try {
        if (!own.includes("--json")) return runBindgen(host, argv.slice(1));
        structured = true;
        let stdout = "";
        const status = runBindgen({ run: (cmd, args) => host.run(cmd, args), join: host.join, exists: host.exists, readFile: host.readFile,
          writeFile: host.writeFile, mkdirp: host.mkdirp, compilerSrc: host.compilerSrc,
          resolvePath: path => host.resolvePath(path), stdout: text => { stdout += text; } },
          argv.slice(1).filter(a => a !== "--json"));
        host.stdout(resultPacket("bindgen", status, { stdout }) + "\n");
        return status;
      } catch (e) {
        if (e instanceof BindgenUsageError) throw new UsageError(e.message);
        if (!structured && e instanceof IrError) { host.stderr(`lith: ${e.message}\n`); return 1; }
        throw e;
      }
    }
    if (argv.length === 0 || own.includes("--help") || argv[0] === "help") {
      host.stdout(own.includes("--json") ? resultPacket(argv[0], 0, { usage: USAGE }) + "\n" : USAGE + "\n");
      return argv.length === 0 ? 2 : 0;
    }
    const action = argv[0]!;
    const index = own.indexOf("--json");
    const json = index !== -1;
    structured = json;
    const args = json ? argv.filter((_, i) => i !== index) : argv;
    if (action === "inspect" && args[1] === "facts") {
      return await inspectFacts(host, args.slice(2), json, timing);
    }
    if (action === "inspect" || action === "explain") {
      const result = action === "explain" ? explain(args.slice(1))
        : await inspectOrOffline(host, host.watchSupport!, args.slice(1));
      host.stdout((json ? resultPacket(action, 0, result)
        : action === "inspect" && args[1] === "tree" && (result as { tree?: string }).tree ? (result as { tree: string }).tree : encodePacket(result as object, 2)) + "\n");
      return 0;
    }
    const statusCode = await runCommand(host, action, args.slice(1), json, {
      compile: async (args, result) => {
        const parsed = parseArgs(args);
        if (result) parsed.result = result;
        rejectUnavailable(parsed);
        try { return await buildOrRun(host, parsed, timing, PARTS); }
        catch (e) {
          if (!(e instanceof CompileFailure)) throw e;
          host.stderr("lith: compilation failed (" + e.message + ")\n");
          return 1;
        }
      },
    });
    if (statusCode !== undefined) return statusCode;
    const watch = action === "check" && own.includes("--watch");
    const p = parseArgs(watch ? args.filter(a => a !== "--watch") : args);
    if (json) p.flags.set("--json", true);
    rejectUnavailable(p);
    const run = async (): Promise<number> => {
      const result: CommandResult = { diagnostics: [], inputs: [] };
      p.result = result;
      let code: number, said = false;
      const say = (status: number): void => {
        said = true;
        host.stdout(resultPacket(action, status, { ...result, inputs: undefined, diagnostics: result.diagnostics.map(d => diagnostic(host, d)) }) + "\n");
      };
      if (json) p.ran = say;
      try {
        code = await buildOrRun(host, p, timing, PARTS, sources);
      } catch (e) {
        if (!json || !(e instanceof CompileFailure) || !result.diagnostics.length) throw e;
        code = 1;
      }
      if (json && !said) say(code);
      return code;
    };
    if (!watch) return await run();
    const target = targetOf(host, p);
    const entry = target.kind === "entry" ? target.entry : target.tsconfig;
    const edits = editsOf(host, entry);
    let status = 0;
    try {
      for (;;) {
        try { status = await run(); }
        catch (e) {
          if (!(e instanceof CompileFailure)) throw e;
          status = 1;
          if (json) host.stdout(resultPacket(action, status, { diagnostics: p.result!.diagnostics.map(d => diagnostic(host, d)) }) + "\n");
        }
        if (!await edits.next(p.result!.inputs!, p.result!.current)) return status;
      }
    } finally { edits.close(); }
  } catch (e) {
    if (structured) {
      const err = e as { code?: number | string; exitCode?: number; message?: string };
      const status = err.exitCode ?? (e instanceof UsageError ? 2 : 1);
      const error = { code: err.code ?? "LITH-CLI", message: err.message ?? String(e) };
      host.stdout(encodePacket({ schemaVersion: 1, command: argv[0], status, error }) + "\n");
      return status;
    }
    if (e instanceof UsageError) {
      host.stderr(`lith: ${e.message}\n(see lith --help for usage)\n`);
      return 2;
    }
    if (e instanceof CompileFailure) {
      if (command !== undefined) {
        host.stderr(`lith ${command.command} (${command.packageName}): command_main.ts calls ${command.module} → run(args: string[], ctx: { root, cwd, packageJson, log }): number | Promise<number>\n`);
      }
      host.stderr(failureText(e));
      return 1;
    }
    if (e instanceof BackendStageError) {
      host.stderr(failureText(e));
      return 1;
    }
    host.stderr(`lith: ${e instanceof Error ? e.message : String(e)}\n`);
    return (e as { exitCode?: number }).exitCode ?? 1;
  } finally {
    if (host.env("LITH_TIMING") === "1" && timing.size > 0) {
      host.stderr(`lith timing: ${[...timing].map(([k, v]) => `${k} ${Math.round(v)} ms`).join(", ")}\n`);
    }
  }
}

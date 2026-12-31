import { UsageError } from "./args.ts";
import { type FrontendDiag } from "../../fe/index.ts";
import { RELEASE_PASSES } from "../../mir/pipeline/release-pipeline.ts";
import { type EscapeReport } from "../../mir/analysis/escape-report.ts";
import { mobileFlagProblem } from "./mobile.ts";
import type { WatchInputs } from "../watch/watch-paths.ts";
import type { InspectorGateway } from "../inspector/gateway.ts";

export const USAGE = `Usage:
  lith build [entry.ts] [-o <executable>] [options]   dev build (-O1, the default profile); --release optimizes the whole program
  lith test [file or directory…] [-f|--filter <regex>] [--lib <archive path>] [--release] [--watch]  finds *.test.ts and *.test.tsx, filtered by relative path
                                                      each path must match a file and each file must register a test. The last line totals files and cases
  lith bench [file…] [-f <regex>]                     release quantiles, throughput and allocation of *.bench.ts
  lith inspect <subcommand> [-i <thread>]             connect to the dev session of this worktree
    status | wait | logs | reload | isolates | isolate | tree | lint | shot | click | fill | press | scroll
    break | stack | locals | mem | eval | step | pause | resume | invoke
  lith inspect facts --escape [entry.ts | --project <tsconfig>] [build options] [-o <.ll directory>]
                                                      offline release build; reports the fate of each allocation site (sroa / removed / stack / heap, with reasons)
  lith explain <CODE>                                  explain TSS1064, LITH-FFI-001 or LITH-TC-002
  lith toolchain prepare | use | pin | import | list | verify
  lith cache status | gc | clean
  lith doctor                                          check the toolchain, linker and cache
  lith --version | version                            the version of this lith and its target
  lith run [entry.ts] [options] [-- <program args>…]  build into a temporary directory, run, and return the program's exit code
  lith init [directory] [--template <name>]           project skeleton and VS Code debug configuration
  lith init [directory] --rust [--dry-run] [--yes]    a native module in Rust for the project: Cargo.toml, "lith.lib", Tokio on the threads of the program
  lith bindgen ir <declarations.json> --roots <name,…> [-o <directory>]   project the reachable closure of native declarations into .gen.ts (lith bindgen --help)
  lith dev [entry.ts] [--inspect[=port] | --inspect-brk[=port]]   enable the local CDP gateway (dynamic port by default)
  lith watch --run <entry.ts> [options] [-- <program args>…]  development incremental compile and between-frame hot swap
  lith check [entry.ts] [--watch] | --project <tsconfig.json>    run only the front end (type check + subset safety check + HIR verification)
  lith <command> [args…]                              command provided by a dependency in "lith": { "commands" }
  lith build --from ll <unit.ll> -o <unit.o> [--target T --cpu C --features F --llvm-pipeline P --codegen-level N --inline-bitcode <directory>]
                                                      run only the LLVM step (the reproduction command printed on an LLVM failure);
                                                      --cpu, --features, --llvm-pipeline, --codegen-level and --inline-bitcode apply only to it
Options:
  Without an entry, bin or main from package.json is used, else src/main.tsx or src/main.ts. Output goes to dist/ by default.
  --json                version 1 structured output (put the program's own arguments after --)
  --all-targets         check each of the five native platforms and the contract without platform conditions
  --target <Rust triple> build / check: x86_64-unknown-linux-gnu, aarch64-unknown-linux-gnu (Linux host),
                        aarch64-linux-android, x86_64-linux-android, aarch64-apple-darwin, aarch64-apple-ios, aarch64-apple-ios-sim
  --dev                 dev profile (default)
  --release             release profile: the whole program is optimized together; LLVM uses default<O2> (dev uses default<O1>)
  --run                 used with watch: start the program and hot swap on file changes
  -g, --debug-info      build / run emit DWARF v5 variable and type information (keeps the current optimization level)
  --no-line-tables      do not emit line tables / the dSYM debug bundle
  --opt-bisect-limit <K>  run only M3 pass applications numbered ≤ K (0 = mandatory passes only, -1 = no limit), one BISECT: line per application on stderr; needs --release
  --disable-pass <a,b>  turn these M3 passes off entirely (${RELEASE_PASSES.join(", ")}; m3-lower-static-access is mandatory and cannot be turned off); needs --release
  --lto                 not available (the ThinLTO shim library does not exist); fails with no fallback
  --jobs <N>            number of Workers in the shared task pool (default LITH_MAX_JOBS, else the logical core count; 1 = serial)
  --cache-dir <dir>     tier0 cache root (default LITH_CACHE_DIR / host default); --no-cache turns it off
  --entry <name>=<path>  independent entry, repeatable; main is the default entry
  --bundle-app           generate the app manifest from *.app.json in the project root
  --apk                  Android target: --bundle-app + --entry library, then package the signed .apk named by -o (aapt2 / d8 / zipalign / apksigner; debug key generated on this machine)
  --entry binary|library  build entry form (default binary; library exports lith_ts_main and defines no main)
  --emit hir|ll|obj     only write each module's HIR segment (<number>.hir + modules.txt, front end only) / .ll / .o into the -o directory, no linking
  --lib <archive path>  link a native module, or an archive that replaces the runtime (may repeat; overrides "lith": { "lib" } in package.json)
  --project <tsconfig>  use an existing project instead of <entry.ts> (only one of the two; build needs -o). Without it, a project that
                        extends @typelith/tsconfig with files=[entry] is generated in a temporary directory
  --work-dir <dir>      put .ll / .o here and keep them (default: a temporary directory, removed on success; kept and printed if LLVM fails with no cache root)
  --requirements <file> write what the reached native modules require (frameworks, permissions, Swift sources…) as JSON; packaging scripts use it to grant them
Environment: LITH_MAX_JOBS, LITH_CACHE_DIR, LITH_VERIFY=cache, LITH_TIMING=1 (prints the milliseconds of each stage and what the passes did to stderr); all are in docs/toolchain/environment.md.`;


export interface CommandResult {
  diagnostics: FrontendDiag[];
  resident?: boolean;
  revision?: number;
  output?: string;
  stdout?: string;
  /** What each front end run read and missed, failed runs included (`check --watch`; not printed). */
  inputs?: WatchInputs[];
  /** False once a source was saved again after this run read it: what it says may be out of date (a watch looks before it waits). */
  current?: (() => boolean) | undefined;
  /** Told what the first build of a watch goes on to do, and nothing once it is over. */
  step?: ((what?: string) => void) | undefined;
}

// The gateway and worktree lock outlive a promotion to an instrumented
// frontend. Neither the checker nor a worker can reuse the other mode's caches.
interface DevSession {
  gateway?: InspectorGateway;
  release?: () => void;
  promote: boolean;
}

/** `lith inspect facts`: the fate log's report, filled by the release lowering (mirLoweringOf) and backEnd (source bytes). */
export interface FactsCollector {
  report?: () => EscapeReport;
  sources?: ReadonlyMap<string, Uint8Array> | undefined;
}

export interface Parsed {
  facts?: FactsCollector;
  named?: Map<string, string>;
  session?: DevSession;
  result?: CommandResult;
  /** Writes the result of a program that `run --json` ran, before a signal can end lith. */
  ran?: (status: number) => void;
  readonly command: "build" | "run" | "check" | "watch";
  readonly entry: string | undefined;
  readonly flags: Map<string, string | true>;
  readonly programArgs: readonly string[];
  /** Each `--lib`, in order. */
  readonly libs?: readonly string[];
}

const VALUE_FLAGS = new Set(["-o", "--jobs", "--opt-bisect-limit", "--disable-pass", "--cache-dir", "--entry", "--emit", "--from", "--lib", "--project", "--work-dir", "--target", "--cpu", "--features", "--llvm-pipeline", "--codegen-level", "--inline-bitcode", "--requirements"]);
const BOOL_FLAGS = new Set(["--all-targets", "--bundle-app", "--apk", "--dev", "--release", "--no-cache", "--help", "--run", "--debug-info", "--no-line-tables"]);

export function parseArgs(argv: readonly string[]): Parsed {
  const [action, ...rest] = argv;
  const command = action === "dev" ? "watch" : action;
  if (command !== "build" && command !== "run" && command !== "check" && command !== "watch") {
    throw new UsageError(command === undefined ? "missing command" : `unknown command ${command}`);
  }
  const flags = new Map<string, string | true>();
  if (action === "dev") flags.set("--run", true);
  const named = new Map<string, string>();
  const libs: string[] = [];
  let entry: string | undefined;
  let programArgs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === "--") {
      if (command !== "run" && command !== "watch") throw new UsageError("only run / watch take program arguments (after --)");
      programArgs = rest.slice(i + 1);
      break;
    }
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const name = a === "-r" ? "--release" : a === "-g" ? "--debug-info" : eq > 0 ? a.slice(0, eq) : a;
    if (name === "--inspect" || name === "--inspect-brk") {
      if (action !== "dev" || flags.has("--inspect") || flags.has("--inspect-brk")) throw new UsageError("choose one inspector mode with lith dev");
      const port = eq > 0 ? a.slice(eq + 1) : "0";
      if (!/^[0-9]+$/.test(port) || Number(port) > 65535) throw new UsageError("invalid inspector port");
      flags.set(name, port);
      continue;
    }
    if (name === "--lto") {
      flags.set("--lto", eq > 0 ? a.slice(eq + 1) : true);
      continue;
    }
    if (VALUE_FLAGS.has(name)) {
      const v = eq > 0 ? a.slice(eq + 1) : rest[++i];
      // A separate word that starts with `-` is the next option, not this one's value (`--features` takes `-sve`; `=` takes anything)
      if (v === undefined || (eq <= 0 && name !== "--features" && v.startsWith("-"))) throw new UsageError(`${name} needs a value`);
      if (name === "--entry" && v.includes("=")) {
        const key = v.slice(0, v.indexOf("="));
        if (!key || named.has(key)) throw new UsageError("invalid or duplicate entry " + key);
        named.set(key, v.slice(key.length + 1));
      } else flags.set(name, v);
      if (name === "--lib") libs.push(v);
    } else if (BOOL_FLAGS.has(name)) {
      flags.set(name, true);
    } else if (a.startsWith("-")) {
      throw new UsageError(`unknown option ${a}`);
    } else if (entry === undefined) {
      entry = a;
    } else {
      throw new UsageError(`extra argument ${a} (one entry per build)`);
    }
  }
  if ((command === "watch") !== flags.has("--run")) throw new UsageError("watch requires --run");
  if (command === "watch" && flags.has("--release")) throw new UsageError("watch requires dev mode");
  if (flags.has("--debug-info")) {
    if (command !== "build" && command !== "run") throw new UsageError("--debug-info applies only to build / run");
    if (flags.has("--no-line-tables")) throw new UsageError("--debug-info and --no-line-tables cannot be used together");
  }
  return { command, entry, flags, programArgs, ...(named.size ? { named } : {}), ...(libs.length ? { libs } : {}) };
}

export function str(p: Parsed, name: string): string | undefined {
  const v = p.flags.get(name);
  return typeof v === "string" ? v : undefined;
}

export function rejectUnavailable(p: Parsed): void {
  const mobileProblem = mobileFlagProblem(p.command, p.flags, p.named !== undefined);
  if (mobileProblem !== undefined) throw new UsageError(mobileProblem);
  const buildOnly = p.command === "check" ? ["--emit", "--from", "-o", "--work-dir"] : p.command === "run" || p.command === "watch" ? ["--emit", "--from"] : [];
  for (const f of buildOnly) if (p.flags.has(f)) throw new UsageError(`${f} does not apply to ${p.command}`);
  if (p.flags.has("--lto")) {
    throw new UsageError("--lto is not available: the C ABI shim library that ThinLTO needs does not exist. There is no fallback; remove --lto (use --release for a release build)");
  }
  if (p.flags.has("--release") && p.flags.has("--dev")) throw new UsageError("give only one of --release and --dev");
  if (p.command === "check" && p.flags.has("--release")) throw new UsageError("--release does not apply to check (check runs only the front end)");
  for (const f of ["--opt-bisect-limit", "--disable-pass"]) {
    if (p.flags.has(f) && !p.flags.has("--release")) throw new UsageError(`${f} applies only to --release (the dev profile has no M3 passes)`);
  }
  const emit = str(p, "--emit");
  if (emit !== undefined && emit !== "hir" && emit !== "ll" && emit !== "obj") {
    throw new UsageError(`--emit ${emit} is not available (only hir, ll, obj)`);
  }
  const from = str(p, "--from");
  if (from === undefined) {
    for (const f of ["--cpu", "--features", "--llvm-pipeline", "--codegen-level", "--inline-bitcode"]) {
      if (p.flags.has(f)) throw new UsageError(`${f} applies only to build --from ll (other builds take target features from the runtime archive and the optimization level from --dev / --release)`);
    }
  }
  if (from !== undefined && from !== "ll") throw new UsageError(`--from ${from} is not available (only ll)`);
}

import type { CliHost, CommandServices, ProgramCapture } from "../../driver/cli-host.ts";
import { Args } from "../../driver/commands/args.ts";
import type { CommandResult } from "../../driver/commands/build-args.ts";
import { entryProjectRoot } from "../../driver/project/entry-project.ts";
import { editsOf, watchKnown } from "../../driver/watch/watch-paths.ts";
import { posixNormalize } from "../../hir/tree/logical-path.ts";

export interface SuiteIO {
  readonly existsSync: (path: string) => boolean;
  readonly isDirectory: (path: string) => boolean;
  readonly children: (path: string) => string[];
  readonly writeFileSync: (path: string, data: string) => void;
  readonly dirname: (path: string) => string;
  readonly basename: (path: string) => string;
  readonly join: (...parts: string[]) => string;
  readonly relative: (from: string, to: string) => string;
  readonly resolve: (...parts: string[]) => string;
  sep: string;
}

export interface SuiteResult {
  files: string[];
  status: number;
  signal?: string | null;
  stdout?: string;
  stderr?: string;
  benchmarks?: ReturnType<typeof benchStats>;
}

function testFile(path: string): boolean { return /\.test\.tsx?$/.test(path); }
function ignored(name: string): boolean { return name.startsWith(".") || name === "node_modules"; }

function discover(io: SuiteIO, cwd: string, input: string[], bench: boolean, filter?: RegExp) {
  const { join, resolve, relative } = io;
  const files = new Set<string>();
  const skipped = new Set<string>();
  const dirs = new Set<string>();
  const missing: string[] = [];
  function visit(path: string, explicit: boolean): boolean {
    if (io.isDirectory(path)) {
      dirs.add(path);
      let matched = false;
      for (const name of io.children(path)) {
        if (!ignored(name) && visit(join(path, name), false)) matched = true;
      }
      return matched;
    }
    if (!explicit && !(bench ? path.endsWith(".bench.ts") : testFile(path))) return false;
    if (!bench && !/\.tsx?$/.test(path)) return false;
    if (filter) {
      const name = relative(cwd, path);
      if (!filter.test(bench ? name : name.split(io.sep).join("/"))) {
        skipped.add(path);
        return false;
      }
    }
    if (bench && !path.endsWith(".ts")) throw Error("Expected TypeScript file " + path);
    files.add(path);
    return true; // Each argument must match, even when another already selected this file.
  }
  for (const name of input.length ? input : ["."]) {
    const path = resolve(cwd, name);
    if ((!bench && !io.existsSync(path)) || !visit(path, true)) missing.push(name);
  }
  if (bench && !files.size) throw Error("No matching .bench.ts files");
  return { files: [...files].sort(), skipped: skipped.size, dirs, missing };
}

// lith:test performs calibration inside the program. Compare repeated samples
// from the same linked executable, excluding its first (warm-up) run.
export function benchStats(samples: string[]) {
  const rows = samples.map(text => text.split("\n").flatMap(line => {
    const m = /^(.+) ([\d.eE+-]+) ns\/op ([\d.eE+-]+) B\/op$/.exec(line);
    return m ? [{ name: m[1]!, ns: Number(m[2]), bytes: Number(m[3]) }] : [];
  }));
  if (!rows[0]?.length || rows.some(row => row.length !== rows[0]!.length)) throw Error("Missing benchmark samples");
  return rows[0].map(({ name }, i) => {
    const values = rows.map(row => {
      if (row[i]!.name !== name || !(row[i]!.ns > 0) || !Number.isFinite(row[i]!.ns)) throw Error("Invalid benchmark sample");
      return row[i]!.ns;
    }).sort((a, b) => a - b);
    const allocations = rows.map(row => {
      const bytes = row[i]!.bytes;
      if (!Number.isFinite(bytes) || bytes < 0) throw Error("Invalid benchmark allocation sample");
      return bytes;
    }).sort((a, b) => a - b);
    const percentile = (sorted: number[], p: number) => sorted[Math.ceil(p * sorted.length) - 1]!;
    const p50Ns = percentile(values, .5);
    return { name, samples: values.length, p50Ns, p99Ns: percentile(values, .99),
      opsPerSecond: 1e9 / p50Ns, allocatedBytesPerOp: percentile(allocations, .5) };
  });
}

export async function runSuite(io: SuiteIO, host: CliHost, command: string, argv: readonly string[],
  compile: CommandServices["compile"], report?: (result: SuiteResult) => void, live = false): Promise<SuiteResult> {
  const { join, relative, sep, writeFileSync } = io;
  const bench = command === "bench";
  const a = new Args(argv, bench ? [] : ["--release", "--watch"], ["--filter", "--jobs"], bench ? [] : ["--lib"]);
  const cwd = host.cwd();
  const filter = a.has("--filter") ? new RegExp(a.get("--filter")!) : undefined;
  const watch = a.has("--watch");
  if (watch && a.has("--release")) throw Error("watch requires dev mode");
  if (watch && !host.watchSupport) throw Error("test --watch requires file watching support");
  const jobs = a.number("--jobs") ?? 4;
  if (jobs === 0) throw Error("Expected a positive job count");
  // Each round has a fresh entry. Keep the probes already retried until a real edit arrives.
  const appeared = new Set<string>();
  for (;;) {
    const { files, dirs, skipped, missing } = discover(io, cwd, a.words, bench, filter);
    const notRun = (status: number, errors = ""): SuiteResult => {
      const summary = "Files 0 ran, 0 passed, 0 failed, " + (skipped + files.length) + " skipped | Tests 0 ran, 0 passed, 0 failed, 0 skipped\n";
      return { files, status, stderr: errors + summary };
    };
    if (!bench && missing.length) {
      const result = notRun(1, missing.map(name => "No matching test files in " + name + "\n").join(""));
      report?.(result);
      return result;
    }
    const roots = new Set(files.map(f => entryProjectRoot(host, f) ?? cwd));
    const [root] = roots;
    if (root === undefined || roots.size !== 1) throw Error("Select files sharing one project");
    const dir = host.makeTempDir(".lith-suite-", root);
    const temp = host.makeTempDir("lith-suite-");
    try {
      const entry = posixNormalize(join(dir, "suite.ts"));
      const binary = join(temp, host.platform === "win32" ? "suite.exe" : "suite");
      const paths = files.map(f => ({
        path: relative(dir, f).split(sep).join("/"),
        file: relative(cwd, f).split(sep).join("/"),
      }));
      // Keep the entry under the owning package for macro resolution. Inherit JSX and paths from the same
      // config as build/check. Without a project, allow the checker to resolve a TSX module even if it has no JSX.
      const project = join(dir, "tsconfig.json");
      const base = join(root, "tsconfig.json");
      const configured = io.existsSync(base);
      const plainTsx = !configured && paths.some(({ path }) => path.endsWith(".tsx"));
      writeFileSync(project, JSON.stringify({ extends: configured ? base : host.baseTsconfig,
        compilerOptions: { moduleDetection: "force", ...(plainTsx ? { jsx: "preserve" } : {}) }, files: [io.basename(entry)], include: [] }));
      writeFileSync(entry, bench ? paths.map(({ path }) => "import " + JSON.stringify(path.replace(/\.ts$/, ".js")) + ";\n").join("")
        : testEntry(paths, jobs, skipped));
      const args = ["build", "-o", binary, "--project", project, "--jobs", String(jobs)];
      if (bench || a.has("--release")) args.push("--release");
      for (const path of a.all("--lib")) args.push("--lib", path);
      const edits = watch ? editsOf(host, entry, watchKnown(entry, appeared), {
        dirs: new Set([...dirs].map(path => posixNormalize(host.frontendFs.realpath(path)))),
        matches: path => !ignored(io.basename(path)) && (testFile(path) || host.frontendFs.directoryExists(path)),
      }) : undefined;
      try {
        const build: CommandResult = { diagnostics: [], inputs: [] };
        const status = await compile(args, watch ? build : undefined);
        let next: Promise<boolean> | undefined;
        const edited = edits && (() => next ??= edits.next(build.inputs!, build.current));
        const say = (result: SuiteResult | undefined): SuiteResult | undefined => {
          if (result) report?.(result);
          return result;
        };
        // What had passed before an interruption is said too
        const result = status !== 0 ? say(bench ? { files, status } : notRun(status))
          : await host.telling(async () => say(await (bench ? runBench(host, files, binary) : runTests(host, binary, files, live, edited))));
        if (!await edited?.()) return result ?? { files, status: 1 };
      } finally { edits?.close(); }
    } finally {
      host.removeDir(dir);
      host.removeDir(temp);
    }
  }
}

// Capturing output must leave the driver free to forward signals too.
async function runTests(host: CliHost, binary: string, files: string[], live: boolean, edited?: () => Promise<boolean>): Promise<SuiteResult | undefined> {
  const capture: ProgramCapture | undefined = live ? undefined : { cwd: host.cwd(), stdout: "", stderr: "", signal: null };
  const child = host.start(binary, [], true, capture);
  const status = await Promise.race([child.exited, ...edited ? [edited().then(more => more ? undefined : child.exited)] : []]);
  if (status !== undefined) return capture
    ? { files, status, signal: capture.signal, stdout: capture.stdout, stderr: capture.stderr }
    : { files, status };
  child.kill("SIGKILL");
  await child.exited;
  return undefined;
}

// Even a single file runs in a Worker. A clean exit alone says nothing about registration.
function testEntry(paths: { path: string; file: string }[], jobs: number, skipped: number): string {
  const lines = [`import { Worker } from "lith:worker";
import { env, exit, onSignal, signalNumber } from "lith:process";
let passed = 0, failed = 0, skipped = 0, failedFiles = 0;
const limit = Number(env["LITH_TEST_SLOW_MS"]);
const slowMs = limit > 0 && limit < 30000 ? limit : 30000;
const running = new Map<string, { label: string; started: number; timer: number }>();
function finish(file: string): void {
  const current = running.get(file);
  if (current === undefined) return;
  clearTimeout(current.timer);
  running.delete(file);
}
function listen(signal: string): void {
  const code = signalNumber(signal);
  if (code === undefined) return;
  onSignal(signal, () => {
    const now = performance.now();
    const stopped = "stopped by " + signal;
    if (running.size === 0) console.error(stopped);
    for (const current of running.values()) {
      const seconds = Math.floor((now - current.started) / 1000);
      console.error(stopped + " while running: " + current.label + " (" + seconds + " s)");
    }
    exit(128 + code);
  });
}
listen("SIGINT");
listen("SIGTERM");
listen("SIGHUP");
function run(worker: Worker, file: string, display: string): Promise<void> {
  return new Promise<void>(resolve => {
    let registered = false, reportedFailure = false, errored = false;
    worker.on("error", error => {
      errored = true;
      console.error("Uncaught", error);
    });
    worker.on("message", message => {
      if (typeof message !== "object" || message === null || !("lithTestFile" in message)) return;
      const { lithTestFile, running: name } = message as { lithTestFile: string; running?: string | null };
      if (lithTestFile !== file) return;
      finish(file);
      if (name !== undefined) {
        if (name !== null) {
          const label = display + ": " + name;
          const started = performance.now();
          const timer = setTimeout(() => console.error("still running after " + slowMs / 1000 + " s: " + label), slowMs);
          running.set(file, { label, started, timer });
        }
        return;
      }
      const counts = message as { lithTestFile: string; passed: number; failed: number; skipped: number };
      passed += counts.passed;
      failed += counts.failed;
      skipped += counts.skipped;
      registered = counts.passed + counts.failed + counts.skipped > 0;
      reportedFailure = counts.failed > 0;
    });
    worker.on("exit", code => {
      finish(file);
      if (errored || (code !== 0 && !reportedFailure)) console.error("Failed " + file);
      else if (!registered) console.error("No tests registered in " + file);
      if (errored || code !== 0 || reportedFailure || !registered) failedFiles++;
      resolve();
    });
  });
}`];
  lines.push("const files: (() => Promise<void>)[] = [");
  for (const { path, file } of paths) {
    // Keep the original single-file diagnostics, including the fallback location without a stack.
    const multi = paths.length > 1;
    const id = multi ? file : path;
    const data = JSON.stringify({ lithTestFile: id, lithTestMulti: multi });
    lines.push(`  () => run(new Worker(new URL(${JSON.stringify(path)}, import.meta.url), { workerData: ${data} }), ${JSON.stringify(id)}, ${JSON.stringify(file)}),`);
  }
  // A file starts as soon as another ends: a slow one holds up nothing but itself.
  lines.push("];", "let next = 0;", "async function work(): Promise<void> { while (next < files.length) await files[next++]!(); }",
    `await Promise.all([${Array(Math.min(jobs, paths.length)).fill("work()").join(", ")}]);`);
  lines.push(`console.error("Files ${paths.length} ran, " + (${paths.length} - failedFiles) + " passed, " + failedFiles + " failed, ${skipped} skipped | Tests " +
  (passed + failed) + " ran, " + passed + " passed, " + failed + " failed, " + skipped + " skipped");
if (failedFiles > 0) exit(1);`);
  return lines.join("\n");
}

// An interruption ends the program with the driver, and nothing is said: a part of the samples is no measurement.
async function runBench(host: CliHost, files: string[], binary: string): Promise<SuiteResult> {
  const samples: string[] = [];
  for (let i = 0; i < 101; i++) {
    const run: ProgramCapture = { cwd: host.cwd(), env: { LITH_BENCH_METRICS: "1" }, stdout: "", stderr: "", signal: null };
    const status = await host.start(binary, [], true, run).exited;
    if (status !== 0) return { files, status, signal: run.signal, stdout: run.stdout, stderr: run.stderr };
    if (i) samples.push(run.stdout);
  }
  return { files, status: 0, benchmarks: benchStats(samples) };
}

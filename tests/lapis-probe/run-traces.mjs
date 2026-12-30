#!/usr/bin/env node
// Parallel headless runner for Lapis traces.
// Compiles each suite with `lith build` (Node host or native binary) and runs the native executable
// with LITH_UI_RENDERER=reference, checking byte-exact equality against `<case>.expected`.
//
// Usage:
//   node tests/lapis-probe/run-traces.mjs [options]
//   --jobs <N>           Parallel suite workers (default: up to 8, sharing the budget in pairs for release)
//   --build-jobs <N>     Per-invocation `lith build --jobs` (default: floor(budget / jobs))
//   --release | --dev    Build mode (default: --release)
//   --lith <path>        Path to lith CLI (.mjs for Node host, or native `lith` binary)
//   --lib <path>         Path to lapis liblith.a (default: shard prefix)
//   --filter <substr>    Run only suites matching substring (repeatable or comma-separated)
//   --project <tsconfig> Run a standalone tsconfig project (e.g. tests/lapis-probe/tsconfig.hello.json)
//   --expected <path>    Optional golden file when using --project
//   --no-cache           Pass --no-cache to `lith build`
//   --cache-dir <dir>    Pass --cache-dir <dir> to `lith build`
//   --build-timeout <ms> Build timeout per suite in ms (default: 180000). The first
//                        suite of each set of macro packages builds alone, with the
//                        whole budget and at least 600000 ms: it compiles the macro
//                        program the others find in the cache.
//   --run-timeout <ms>   Run timeout per suite in ms (default: 30000)
//   --keep-temp          Preserve `.lith-trace-*` dir on failure
//   --json <path>        Write JSON report to path
//   --actual-dir <dir>   Write the stdout of each case whose output differs from its .expected to <dir>/<id>.actual
//   --verbose | -v       Print stdout/stderr details
//   --help | -h          Show this help

import { buildParallelism } from "../../tools/build/build-parallelism.mjs";
import { admit, capacity } from "../../tools/lib/joblock.mjs";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { traceSuites } from "./trace-suites.mjs";
import { lapisArchive } from "./archive.mjs";
import { nativeLith } from "../../tools/lib/native-lith.mjs";
import { discoverMacros } from "../../packages/compiler/src/driver/project/lith-config.ts";
import { createReadonlyFs } from "../../packages/compiler/src/driver/project/readonly-fs.ts";
import { end } from "../../tools/lib/end.mjs";

const PROBE_DIR = dirname(fileURLToPath(import.meta.url));
const LITH_DIR = resolve(PROBE_DIR, "../..");
const TRACE_TSCONFIG = join(PROBE_DIR, "tsconfig.trace.json");
// A first build compiles everything from nothing.
const COLD_BUILD_TIMEOUT_MS = 600000;

const USAGE = `Usage: node tests/lapis-probe/run-traces.mjs [options]

Options:
  --jobs <N>            Max concurrent suites (default: up to 8, sharing the budget in pairs for release)
  --build-jobs <N>      Per-build \`lith build --jobs\` (default: auto-partitioned from budget)
  --release             Build in release mode (default)
  --dev                 Build in dev mode
  --lith <path>         Path to lith CLI (.mjs/.js/.cjs runs via node; otherwise executed directly)
  --lith-bin <path>     Alias for --lith (for passing a native \`lith\` binary)
  --lib <path>          Path to lapis liblith.a (default: ${lapisArchive})
  --filter <substr>     Filter cases by substring (repeatable or comma-separated)
  --project <tsconfig>  Build & run a standalone tsconfig project instead of the trace suites
  --expected <path>     Optional golden stdout file for --project
  --no-cache            Pass --no-cache to \`lith build\`
  --cache-dir <dir>     Pass --cache-dir <dir> to \`lith build\`
  --build-timeout <ms>  Per-suite build timeout in ms (default: 180000)
  --run-timeout <ms>    Per-suite run timeout in ms (default: 30000)
  --keep-temp           Keep temporary build directory on failure
  --json <path>         Write JSON results summary to <path>
  --actual-dir <dir>    Write each mismatching case's stdout to <dir>/<suite>/<case>.actual (for review / classification)
  --verbose, -v         Print full output for failures (and stdout for --project)
  --help, -h            Show this help message`;

function parseArgs(argv) {
  const opts = {
    jobs: undefined,
    buildJobs: undefined,
    mode: "release",
    lith: undefined,
    lib: undefined,
    filters: [],
    project: undefined,
    expected: undefined,
    noCache: false,
    cacheDir: undefined,
    buildTimeout: 180_000,
    runTimeout: 30_000,
    keepTemp: false,
    json: undefined,
    actualDir: undefined,
    verbose: false,
    help: false,
  };

  const flags = {
    "--help": { help: true }, "-h": { help: true },
    "--verbose": { verbose: true }, "-v": { verbose: true },
    "--release": { mode: "release" }, "--dev": { mode: "dev" },
    "--no-cache": { noCache: true }, "--keep-temp": { keepTemp: true },
  };
  const paths = {
    "--lith": "lith", "--lith-bin": "lith", "--lib": "lib", "--project": "project",
    "--expected": "expected", "--cache-dir": "cacheDir", "--json": "json", "--actual-dir": "actualDir",
  };
  const jobs = { "--jobs": "jobs", "-j": "jobs", "--build-jobs": "buildJobs" };
  const timeouts = { "--build-timeout": "buildTimeout", "--run-timeout": "runTimeout" };

  const nextVal = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} requires a value`);
    return argv[i + 1];
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const val = () => (eq > 0 ? arg.slice(eq + 1) : nextVal(i++, flag));

    if (Object.hasOwn(flags, flag)) {
      Object.assign(opts, flags[flag]);
    } else if (Object.hasOwn(paths, flag)) {
      opts[paths[flag]] = resolve(val());
    } else if (Object.hasOwn(jobs, flag)) {
      const n = Number(val());
      if (!Number.isInteger(n) || n < 1) throw new Error(`${flag === "-j" ? "--jobs" : flag} must be a positive integer`);
      opts[jobs[flag]] = n;
    } else if (Object.hasOwn(timeouts, flag)) {
      const n = Number(val());
      if (!Number.isFinite(n) || n < 1000) throw new Error(`${flag} must be >= 1000 ms`);
      opts[timeouts[flag]] = n;
    } else if (flag === "--filter") {
      for (const part of val().split(",")) {
        const trimmed = part.trim();
        if (trimmed.length > 0) opts.filters.push(trimmed);
      }
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function spawnAsync(command, args, { cwd, env, timeoutMs }) {
  return new Promise((resolvePromise) => {
    const start = performance.now();
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let settled = false;

    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ...result,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks),
        durationMs: Math.round(performance.now() - start),
        timedOut,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 3000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (err) => done({ status: null, signal: null, error: err }));
    child.on("close", (status, signal) => done({ status, signal, error: null }));
  });
}

function diffBuffers(actual, expected) {
  const minLen = Math.min(actual.length, expected.length);
  let byteOffset = -1;
  for (let i = 0; i < minLen; i++) {
    if (actual[i] !== expected[i]) {
      byteOffset = i;
      break;
    }
  }
  if (byteOffset < 0 && actual.length === expected.length) return null;
  if (byteOffset < 0) byteOffset = minLen;

  const actualLines = actual.toString("utf8").split("\n");
  const expectedLines = expected.toString("utf8").split("\n");
  const maxLines = Math.max(actualLines.length, expectedLines.length);
  let diffLine = 1;
  for (let i = 0; i < maxLines; i++) {
    if (actualLines[i] !== expectedLines[i]) {
      diffLine = i + 1;
      break;
    }
  }
  const expLine = expectedLines[diffLine - 1] ?? "<EOF>";
  const actLine = actualLines[diffLine - 1] ?? "<EOF>";
  return `golden mismatch at byte ${byteOffset} (line ${diffLine}, actual=${actual.length}B vs expected=${expected.length}B)\n  expected: ${JSON.stringify(expLine)}\n  actual:   ${JSON.stringify(actLine)}`;
}

function firstLines(text, maxLines = 12) {
  const lines = text.trim().split("\n");
  if (lines.length <= maxLines) return text.trim();
  return [...lines.slice(0, maxLines), `... (${lines.length - maxLines} more lines)`].join("\n");
}

function discoverCases(opts) {
  if (opts.project !== undefined) {
    if (!existsSync(opts.project)) {
      throw new Error(`--project not found: ${opts.project}`);
    }
    return [{
      id: relative(LITH_DIR, opts.project) || basename(opts.project),
      kind: "project",
      cwd: dirname(opts.project),
      tsconfig: opts.project,
      expectedPath: opts.expected,
    }];
  }

  const all = [];
  for (const { name, suite, entry, project } of traceSuites()) {
    const stem = entry.replace(/\.tsx?$/, "");
    all.push({
      id: `${name}/${stem}`,
      kind: "suite",
      cwd: suite,
      entry: join(suite, entry),
      tsconfig: project,
      expectedPath: join(suite, `${stem}.expected`),
    });
  }

  if (opts.filters.length === 0) return all;
  return all.filter((c) => {
    const hay = `${c.id} ${relative(LITH_DIR, c.entry)}`;
    return opts.filters.some((f) => hay.includes(f));
  });
}

// Only the three trace suites without a project need a temporary macro package.
function writeD60SuitePackageJson(suiteDir, tempDir) {
  const srcPkgPath = join(suiteDir, "package.json");
  const srcPkg = JSON.parse(readFileSync(srcPkgPath, "utf8"));
  const hasKeys = (obj, ...keys) => obj !== null && typeof obj === "object" && !Array.isArray(obj)
    && Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));
  const strings = value => Array.isArray(value) && value.length > 0 && value.every(s => typeof s === "string");
  const unsupported = field => new Error(`Unsupported trace suite configuration in ${srcPkgPath}: ${field}`);

  if (!hasKeys(srcPkg, "name", "private", "type", "workspaces", "lith") || typeof srcPkg.name !== "string"
      || srcPkg.private !== true || srcPkg.type !== "module" || !strings(srcPkg.workspaces)) {
    throw unsupported("expected a private module with name, workspaces and lith");
  }
  const { lith: srcLith } = srcPkg;
  const rawMacros = srcLith?.macros;
  const usesI18n = Array.isArray(rawMacros) && rawMacros[0] === "@typelith/i18n/compiler";
  const entry = rawMacros?.[usesI18n ? 1 : 0];
  if (!Array.isArray(rawMacros) || rawMacros.length !== (usesI18n ? 2 : 1)
      || !hasKeys(entry, "module", "options") || entry.module !== "@lapisui/compiler/lith") {
    throw unsupported("lith.macros must contain optional @typelith/i18n/compiler followed by @lapisui/compiler/lith with options");
  }
  const lapisOpts = entry.options;
  const theme = lapisOpts?.theme;
  const validOptions = hasKeys(lapisOpts, "unknownClass")
    || (!usesI18n && typeof theme === "string" && hasKeys(lapisOpts, "theme", "unknownClass"));
  if (!validOptions || typeof lapisOpts.unknownClass !== "string") {
    throw unsupported("expected unknownClass and an optional non-i18n theme in Lapis options");
  }

  // Only declare `lapis` directly so `lapis-compiler` is discovered transitively via the macro field (`packages/lapis/package.json`).
  const deps = { "@lapisui/core": `file:${join(LITH_DIR, "packages/lapis")}` };
  const macros = {
    "@lapisui/compiler": theme === undefined ? lapisOpts : { ...lapisOpts, theme: resolve(suiteDir, theme) },
  };
  if (usesI18n) {
    const { locales, sourceLocale, i18n } = srcLith;
    if (!hasKeys(srcLith, "macros", "locales", "sourceLocale", "i18n") || !strings(locales)
        || typeof sourceLocale !== "string" || !hasKeys(i18n, "missing", "catalogs")
        || typeof i18n.missing !== "string" || typeof i18n.catalogs !== "string") {
      throw unsupported("expected lith.locales, sourceLocale, i18n.missing and i18n.catalogs");
    }
    deps["@typelith/i18n"] = `file:${join(LITH_DIR, "packages/i18n")}`;
    macros["@typelith/i18n"] = { sourceLocale, missing: i18n.missing, catalogs: resolve(suiteDir, i18n.catalogs) };
  } else if (!hasKeys(srcLith, "macros")) {
    throw unsupported("expected only lith.macros without @typelith/i18n/compiler");
  }

  writeFileSync(join(tempDir, "package.json"), JSON.stringify({
    name: srcPkg.name,
    private: true,
    type: "module",
    dependencies: deps,
    lith: usesI18n ? { locales: srcLith.locales, macros } : { macros },
  }, null, 2));
}

// The directories of the macro packages of a case's project, which tell which macro program its build compiles.
function macroPackagesOf(c) {
  const fs = createReadonlyFs({ bytes: readFileSync, text: (path) => readFileSync(path, "utf8"), stat: statSync, realpath: realpathSync });
  const tempDir = c.tsconfig === undefined ? mkdtempSync(join(c.cwd, ".lith-trace-")) : undefined;
  try {
    if (tempDir !== undefined) writeD60SuitePackageJson(c.cwd, tempDir);
    return discoverMacros(fs, tempDir === undefined ? c.tsconfig : join(tempDir, "package.json")).map((m) => m.dir).join("\0");
  } finally {
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
  }
}

async function ensureStyleFields() {
  const generated = [
    "packages/lapis/src/generated/style-fields.ts",
    "packages/lapis/src/generated/style-table.ts",
    "packages/lapis-compiler/src/generated/style-fields.ts",
  ];
  if (generated.some((file) => !existsSync(join(LITH_DIR, file)))) {
    const { generateStyleFields } = await import("../../tools/lapis/gen-style-fields.mjs");
    await generateStyleFields();
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }

  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }

  opts.lith ??= nativeLith();
  if (!existsSync(opts.lith)) {
    console.error(`Error: --lith binary not found: ${opts.lith}`);
    process.exit(2);
  }
  if (!existsSync(opts.lib ?? lapisArchive)) {
    console.error(`Error: --lib archive not found: ${opts.lib ?? lapisArchive}`);
    process.exit(2);
  }

  await ensureStyleFields();

  const cases = discoverCases(opts);
  if (cases.length === 0) {
    console.error(`Error: no trace cases matched (filters: ${opts.filters.join(", ") || "<none>"})`);
    process.exit(2);
  }

  const envMax = Number(process.env.LITH_MAX_JOBS);
  const totalBudget = Number.isInteger(envMax) && envMax > 0 ? envMax : capacity ?? availableParallelism();
  const { workers: jobs, threads: buildJobs } = admit(buildParallelism(cases.length, totalBudget, {
    jobs: opts.jobs, buildJobs: opts.buildJobs, release: opts.mode === "release",
  }));

  const activeTempDirs = new Set();
  const cleanupTempDirs = () => {
    for (const dir of activeTempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors on shutdown
      }
    }
    activeTempDirs.clear();
  };
  const onSignal = (sig) => {
    cleanupTempDirs();
    process.exit(sig === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const modeFlag = opts.mode === "dev" ? "--dev" : "--release";

  console.log(
    `Running ${cases.length} Lapis trace case${cases.length === 1 ? "" : "s"} ` +
    `(mode=${modeFlag}, jobs=${jobs}, build-jobs=${buildJobs}, lith=${relative(LITH_DIR, opts.lith) || opts.lith}, lib=${relative(LITH_DIR, opts.lib ?? lapisArchive)})`,
  );

  const totalStart = performance.now();
  const results = new Array(cases.length);
  let completed = 0;

  async function runOne(c, threads, buildTimeout) {
    const tempParent = c.kind === "suite" ? c.cwd : tmpdir();
    const tempDir = mkdtempSync(join(tempParent, ".lith-trace-"));
    activeTempDirs.add(tempDir);
    let keepThisTemp = false;

    try {
      let projectPath;
      if (c.tsconfig === undefined) {
        writeD60SuitePackageJson(c.cwd, tempDir);
        projectPath = join(tempDir, "tsconfig.json");
        writeFileSync(
          projectPath,
          JSON.stringify({ extends: TRACE_TSCONFIG, files: [c.entry], include: [] }),
        );
      } else {
        projectPath = c.tsconfig;
      }

      const executable = join(tempDir, "app");
      const buildArgs = [
        "build",
        modeFlag,
        ...(opts.lib ? ["--lib", opts.lib] : []),
        "--jobs",
        String(threads),
        ...(opts.noCache ? ["--no-cache"] : []),
        ...(opts.cacheDir !== undefined ? ["--cache-dir", opts.cacheDir] : []),
        "--project",
        projectPath,
        "-o",
        executable,
      ];

      const buildRes = await spawnAsync(opts.lith, buildArgs, {
        cwd: c.cwd,
        env: { ...process.env, LITH_MAX_JOBS: String(threads) },
        timeoutMs: buildTimeout,
      });

      let runRes;
      function failure(stage, reason, detail, allowKeep = true) {
        keepThisTemp = allowKeep && opts.keepTemp;
        return {
          id: c.id, ok: false, stage, reason,
          buildMs: buildRes.durationMs, runMs: runRes?.durationMs ?? 0, detail,
          ...(allowKeep ? { tempDir: keepThisTemp ? tempDir : undefined } : {}),
        };
      }

      function processFailure(stage, res, timeout) {
        if (!res.error && !res.timedOut && res.status === 0) return;
        const reason = res.error
          ? `${stage === "build" ? "spawn" : "exec"} error: ${res.error.message}`
          : res.timedOut
            ? `${stage} timed out after ${timeout}ms`
            : `${stage} exit=${res.status}${res.signal ? ` signal=${res.signal}` : ""}`;
        const detail = (res.stderr.toString("utf8") || res.stdout.toString("utf8")).trim();
        return failure(stage, reason, detail);
      }

      const buildFailure = processFailure("build", buildRes, buildTimeout);
      if (buildFailure) return buildFailure;

      runRes = await spawnAsync(executable, [], {
        cwd: c.kind === "suite" ? LITH_DIR : c.cwd,
        env: { ...process.env, LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" },
        timeoutMs: opts.runTimeout,
      });

      const runFailure = processFailure("run", runRes, opts.runTimeout);
      if (runFailure) return runFailure;

      const stdoutText = runRes.stdout.toString("utf8");
      // Both modes must match the same pixel/field golden below AND warn once
      // for the two uses of the unenumerated token (class-dynamic.tsx, the token toneClass assembles).
      if (c.id === "lapis-trace/class-dynamic") {
        const warnings = runRes.stderr.toString("utf8").split(/\r?\n/).filter(line => line.includes("lapis: unknown class"));
        const expected = "lapis: unknown class 'bg-green-500' ignored (not a supported class, or not in any string literal of the program)";
        if (warnings.length !== 1 || warnings[0] !== expected) {
          return failure("assert", "expected one missing dynamic class warning in both modes", JSON.stringify(warnings), false);
        }
      }
      if (/^FAIL\b/m.test(stdoutText)) {
        return failure("assert", "stdout contains FAIL line", stdoutText);
      }

      if (c.expectedPath !== undefined) {
        if (!existsSync(c.expectedPath)) {
          return failure("golden", `missing expected file: ${relative(LITH_DIR, c.expectedPath)}`, "");
        }
        const expected = readFileSync(c.expectedPath);
        const diff = diffBuffers(runRes.stdout, expected);
        if (diff !== null) {
          const result = failure("golden", "stdout differs from .expected", diff);
          if (opts.actualDir !== undefined) {
            const out = join(opts.actualDir, c.id + ".actual");
            mkdirSync(dirname(out), { recursive: true });
            writeFileSync(out, runRes.stdout);
          }
          return result;
        }
      }

      return {
        id: c.id,
        ok: true,
        stage: "pass",
        reason: "",
        buildMs: buildRes.durationMs,
        runMs: runRes.durationMs,
        stdoutBytes: runRes.stdout.length,
        detail: opts.verbose && c.kind === "project" ? stdoutText : "",
      };
    } finally {
      activeTempDirs.delete(tempDir);
      if (!keepThisTemp) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    }
  }

  async function record(idx, threads, buildTimeout) {
    const c = cases[idx];
    const res = await runOne(c, threads, buildTimeout);
    results[idx] = res;
    completed++;
    const pad = String(cases.length).length;
    const tag = `[${String(completed).padStart(pad)}/${cases.length}]`;
    const timing = `build ${(res.buildMs / 1000).toFixed(2)}s, run ${(res.runMs / 1000).toFixed(2)}s`;
    if (res.ok) {
      console.log(`${tag} PASS ${res.id} (${timing})`);
      if (res.detail) console.log(res.detail.trimEnd());
    } else {
      console.log(`${tag} FAIL ${res.id} [${res.stage}: ${res.reason}] (${timing})`);
      if (res.detail) {
        const shown = opts.verbose ? res.detail : firstLines(res.detail, 12);
        for (const line of shown.split("\n")) console.log(`    ${line}`);
      }
      if (res.tempDir) console.log(`    kept temp dir: ${res.tempDir}`);
    }
  }

  // A case whose project has macro packages that no case before it had compiles their program. Alone, it makes it once;
  // started together, each would make it again.
  const cold = [], rest = [], made = new Set();
  for (const [idx, c] of cases.entries()) {
    const program = macroPackagesOf(c);
    if (program !== "" && !made.has(program)) {
      made.add(program);
      cold.push(idx);
    } else rest.push(idx);
  }
  for (const idx of cold) await record(idx, jobs * buildJobs, Math.max(opts.buildTimeout, COLD_BUILD_TIMEOUT_MS));

  let next = 0;
  async function worker() {
    while (next < rest.length) await record(rest[next++], buildJobs, opts.buildTimeout);
  }

  await Promise.all(Array.from({ length: jobs }, () => worker()));

  const durationMs = Math.round(performance.now() - totalStart);
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;

  console.log(
    `\nSummary: ${results.length} total | ${passed} PASS | ${failed} FAIL ` +
    `(mode=${modeFlag}, jobs=${jobs}, build-jobs=${buildJobs}, ${(durationMs / 1000).toFixed(2)}s)`,
  );

  if (failed > 0) {
    const byStage = new Map();
    for (const r of results) {
      if (!r.ok) byStage.set(r.stage, (byStage.get(r.stage) ?? 0) + 1);
    }
    const breakdown = [...byStage.entries()].map(([k, v]) => `${k}=${v}`).join(", ");
    console.log(`Failure breakdown: ${breakdown}`);
  }

  if (opts.json !== undefined) {
    writeFileSync(
      opts.json,
      JSON.stringify(
        {
          total: results.length,
          passed,
          failed,
          durationMs,
          mode: opts.mode,
          jobs,
          buildJobs,
          lith: opts.lith,
          lib: opts.lib,
          results: results.map(({ id, ok, stage, reason, buildMs, runMs, stdoutBytes }) => ({
            id,
            ok,
            stage,
            reason: reason || undefined,
            buildMs,
            runMs,
            stdoutBytes,
          })),
        },
        null,
        2,
      ),
    );
  }

  await end(failed === 0 ? 0 : 1);
}

await main();

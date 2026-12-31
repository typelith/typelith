#!/usr/bin/env node
// The Node 26 truth anchor for tests/trace. Nothing in a commit can say "this expectation is right";
// the checks here come from the sources and from a real Node run.
//
//   node tools/corpus/reference.mjs --check            static, read-only, seconds (light tier):
//        - every case has a manifest row whose `src` equals the dependency hash of the program (the file, its relative imports,
//          @include files and the Node `lith:*` shims it uses; the hash the old runner recorded);
//        - a file-header `// @deviation: #N — <what differs>` holds exactly when the manifest row says "deviation": true;
//        - the numbers and programs of docs/language/deviations.md and of the headers agree, in both directions.
//   node tools/corpus/reference.mjs --check --node [--base <ref> | --only <name,...>]
//        also (the tier `mr`): every NEW or CHANGED non-deviation fixture (program, .expected, or manifest row differing from
//        the merge base) is run on the pinned Node (26.x) and its stdout and exit code must equal the committed .expected / row.
//        Fixtures Node cannot run (lith:native: imports, node+native / constant / none suites) are listed with the reason, never skipped silently.
//        A program that calls a lith:* API whose Node shim has no mapping (the shim prints shims.UNMAPPED_MARK to stderr, e.g.
//        lith:ffi's fromPointer) is a finding: such a program is lith-only and needs `@deviation`.
// Exit 0 pass, 1 a finding, 2 a tool is missing (not run; never a pass).

import { mergeBase } from "../gates/change.mjs";
import { admit } from "../lib/joblock.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { options } from "../lib/cli.mjs";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";

import { discoverCases } from "./cases.mjs";
import { readExpectReject } from "./expect-reject.mjs";
import { readPassList } from "./passlist.mjs";
import * as ts from "../lib/typescript.mjs";
import { end } from "../lib/end.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TRACE = join(LITH, "tests/trace");
const SHIMS = join(LITH, "packages/host-node/src/lith");
const shimPath = (spec, shims) => spec.startsWith("lith:") && shims.LITH_NODE_MODULES.includes(spec.slice(5))
  ? join(SHIMS, spec.slice(5) + ".mjs") : undefined;
const hash16 = /^[0-9a-f]{16}$/;
// The numbers at the start of the header: "#3", or "#1, R7"
const DEVIATIONS = /^(?:(?:#|R)\d+(?:,\s*(?=#|R))?)+(?=\s)/;
export const deviationNumbers = (header) => (DEVIATIONS.exec(header)?.[0] ?? "").split(/,\s*/).filter(Boolean);

const TRANSPILE = { useDefineForClassFields: true, verbatimModuleSyntax: true };
const relativeImport = (s) => s.startsWith("./") || s.startsWith("../");

// Worker entries are part of the program even though they are not import declarations.
function workerEntry(node, tree) {
  if (!ts.isNewExpression(node) || !ts.isIdentifier(node.expression) || node.expression.text !== "Worker") return;
  const url = node.arguments?.[0];
  if (!url || !ts.isNewExpression(url) || !ts.isIdentifier(url.expression) || url.expression.text !== "URL") return;
  const [path, base] = url.arguments ?? [];
  if (path && ts.isStringLiteralLikeNode(path) && relativeImport(path.text) && base?.getText(tree) === "import.meta.url") return path;
}

/** The old runner's dependency hash (tools/lib/trace-expected.mjs depHash): sha256 over the file, its relative imports and used shims. */
export function srcHash(file, includes, shims) {
  const hash = createHash("sha256");
  const seen = new Set();
  const lith = new Set();
  let usesAls = false;
  const add = (path, bytes) => {
    if (seen.has(path)) return;
    seen.add(path);
    if (seen.size > 1) hash.update("\0");
    hash.update(bytes);
    const text = bytes.toString("utf8");
    usesAls ||= /\bAsyncLocalStorage\b/.test(text);
    const tree = ts.parse(path, text);
    let hasLith = false;
    const visit = (node) => {
      let specifier;
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        specifier = node.moduleSpecifier;
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        specifier = node.arguments[0];
      } else specifier = workerEntry(node, tree);
      if (specifier && ts.isStringLiteralLikeNode(specifier)) hasLith ||= specifier.text.startsWith("lith:");
      if (specifier && ts.isStringLiteralLikeNode(specifier) && relativeImport(specifier.text)) {
        const dep = ts.resolveImport(specifier.text, path)?.resolvedFileName;
        if (!dep) throw new Error(`${path}: cannot resolve local import ${JSON.stringify(specifier.text)}`);
        if (!seen.has(dep)) add(dep, readFileSync(dep));
      }
      node.forEachChild(visit);
    };
    visit(tree);
    if (hasLith && !tree.isDeclarationFile) {
      const js = ts.transpile(text, { fileName: path, ...TRANSPILE }).outputText;
      for (const { text: name } of ts.importSpecifiers("module.js", js)) {
        if (shimPath(name, shims)) lith.add(name.slice(5));
      }
    }
  };
  add(resolve(file), readFileSync(file));
  for (const f of includes) if (!seen.has(resolve(f))) add(resolve(f), readFileSync(resolve(f)));
  if (usesAls) {
    const p = join(SHIMS, "als.mjs");
    if (!seen.has(p)) add(p, readFileSync(p));
  }
  for (const name of lith) {
    const p = join(SHIMS, `${name}.mjs`);
    if (!seen.has(p)) add(p, readFileSync(p));
  }
  return hash.digest("hex").slice(0, 16);
}

const includesOf = (c) => c.directives.includes.map((p) => resolve(dirname(c.file), p));

function readNameSet(file) {
  if (!existsSync(file)) return new Set();
  return new Set(
    readFileSync(file, "utf8")
      .split("\n")
      .map((l) => l.replace(/#.*$/, "").trim().split(/\s+/)[0])
      .filter(Boolean),
  );
}

/** Verify every trace case belongs to at least one and at most one of {pass-dev, expect-reject, known-red}. */
export function partitionFindings(cases, lists) {
  const pass = lists.pass instanceof Set ? lists.pass : readPassList(lists.pass).names;
  const passSet = pass instanceof Set ? pass : new Set(pass);
  const rejSet = lists.reject instanceof Set ? lists.reject : new Set(readExpectReject(lists.reject).entries.map((e) => e.name));
  const redSet = lists.knownRed instanceof Set ? lists.knownRed : readNameSet(lists.knownRed);
  const discovered = new Set(cases.map((c) => c.name));
  const out = [];
  for (const c of cases) {
    const inLists = [
      passSet.has(c.name) ? "pass-dev.txt" : null,
      rejSet.has(c.name) ? "expect-reject.txt" : null,
      redSet.has(c.name) ? "known-red.txt" : null,
    ].filter(Boolean);
    if (inLists.length === 0) out.push(`${c.name}: not in any corpus status list (pass-dev.txt / expect-reject.txt / known-red.txt); stray cases are not allowed`);
    else if (inLists.length > 1) out.push(`${c.name}: appears in several corpus status lists (${inLists.join(", ")})`);
  }
  for (const [label, set] of [["pass-dev.txt", passSet], ["expect-reject.txt", rejSet], ["known-red.txt", redSet]]) {
    for (const name of set) {
      if (!discovered.has(name)) out.push(`${name}: listed in ${label} but missing on disk under tests/trace`);
    }
  }
  return out;
}

export function deviationFindings(c) {
  const out = [];
  const header = c.directives.deviation;
  const marked = c.row?.deviation === true;
  if (header != null && !marked) out.push(`${c.name}: the file header has @deviation but the manifest row lacks "deviation": true`);
  if (header == null && marked) out.push(`${c.name}: the manifest row has "deviation": true but the file header has no @deviation (a false deviation mark)`);
  if (header != null && deviationNumbers(header).length === 0) out.push(`${c.name}: @deviation does not start with a number of docs/language/deviations.md (#N or RN): ${JSON.stringify(header.slice(0, 80))}`);
  return out;
}

export function deviationTableFindings(cases, doc, trace = TRACE) {
  const out = [], listed = new Set(), ids = new Set();
  for (const entry of doc.split(/^### (?=(?:#|R)\d+ )/m).slice(1)) {
    const id = /^\S+/.exec(entry)[0];
    if (ids.has(id)) out.push(`deviation ${id}: duplicate number`);
    ids.add(id);
    const programs = /^Programs: (.*)$/m.exec(entry)?.[1] ?? "";
    const paths = [...programs.matchAll(/`(tests\/trace\/[^`]+\.tsx?)`/g)];
    if (!paths.length && !/^No program: \S/m.test(entry)) out.push(`deviation ${id}: neither a program nor the reason for having none`);
    for (const [, path] of paths) listed.add(`${id} ${path}`);
  }
  if (!ids.size) out.push("docs/language/deviations.md lists no deviation");
  for (const c of cases) {
    if (c.directives.deviation == null) continue;
    for (const id of deviationNumbers(c.directives.deviation)) {
      const key = `${id} tests/trace/${relative(trace, c.file).replaceAll("\\", "/")}`;
      if (!listed.delete(key)) out.push(`deviation ${key}: not in docs/language/deviations.md`);
      if (!existsSync(c.file.replace(/\.tsx?$/, ".expected"))) out.push(`deviation ${key}: missing .expected`);
    }
  }
  for (const key of listed) out.push(`deviation ${key}: missing the program or its @deviation`);
  return out;
}

// Validate the original WPT sources before the runner substitutes a random port.
export function wptCases(shims) {
  const cases = discoverCases(join(LITH, "tests/wpt"));
  const findings = staticFindings(cases, shims);
  for (const c of cases) {
    if (c.row?.deviation === true && !c.expectedFile.endsWith(".dev.expected"))
      findings.push(c.name + ": missing exact Lith .dev.expected");
  }
  return { cases, findings };
}

/** Static findings for every case (pure over the source tree). */
export function staticFindings(cases, shims, lists) {
  const out = [...(cases.manifestProblems ?? [])];
  const isTrace = cases[0]?.file.startsWith(TRACE + "/");
  if (isTrace) out.push(...deviationTableFindings(cases, readFileSync(join(LITH, "docs/language/deviations.md"), "utf8")));
  const resolvedLists = lists ?? (isTrace
    ? { pass: join(LITH, "tests/pass-dev.txt"), reject: join(LITH, "tests/expect-reject.txt"), knownRed: join(LITH, "tests/known-red.txt") }
    : undefined);
  let passSet;
  if (resolvedLists) {
    out.push(...partitionFindings(cases, resolvedLists));
    const p = resolvedLists.pass instanceof Set ? resolvedLists.pass : readPassList(resolvedLists.pass).names;
    passSet = p instanceof Set ? p : new Set(p);
  }
  for (const c of cases) {
    const row = c.row;
    if (row === null) { if (c.manifestMissing) out.push(`${c.name}: the manifest has no row for this program`); continue; }
    if (passSet?.has(c.name) && c.outcome === "ok" && (row.exit ?? 0) === 0 && existsSync(c.expectedFile)) {
      if (readFileSync(c.expectedFile, "utf8").trim().length === 0) {
        out.push(`${c.name}: outcome=ok (exit 0)  passing corpus case has an empty .expected (zero assertions give a false pass; it must print observable results)`);
      }
    }
    out.push(...deviationFindings(c));
    if (typeof row.src !== "string" || !hash16.test(row.src)) { out.push(`${c.name}: the manifest row's src is not 16 hex digits`); continue; }
    let actual;
    try { actual = srcHash(c.file, includesOf(c), shims); } catch (e) { out.push(`${c.name}: cannot compute the src hash (${e.message})`); continue; }
    if (actual !== row.src) out.push(`${c.name}: src hash ${row.src} ≠ the program's current ${actual} (the program or a dependency changed; bless against Node again)`);
  }
  return out;
}

function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** Absolute paths below tests/trace that differ between `sha` and the working tree, untracked ones included. `root`: of the repository, where a pathspec starts. */
export function changedPaths(sha, root = LITH) {
  const diff = git(root, "diff", "--name-only", "-z", sha, "--", "tests/trace") + git(root, "ls-files", "-z", "--others", "--exclude-standard", "--", "tests/trace");
  return new Set(diff.split("\0").filter(Boolean).map((p) => resolve(root, p)));
}

const suiteOf = (c, root = TRACE) => {
  const dir = join(root, c.suite === "." ? "" : c.suite);
  return { dir, ...JSON.parse(readFileSync(join(dir, "suite.json"), "utf8")) };
};

/** Cases whose program, expectation files or manifest row differ from the merge base. */
export function changedCases(cases, sha) {
  const paths = changedPaths(sha);
  const oldRows = new Map();
  const rowsAt = (manifest) => {
    if (!oldRows.has(manifest)) {
      const rows = new Map();
      const path = relative(LITH, manifest), root = LITH;
      const old = git(root, "ls-tree", "-z", sha, "--", path) ? git(root, "show", `${sha}:${path}`) : "";
      for (const line of old.split("\n")) {
        if (line.trim()) { const row = JSON.parse(line); if (row.name !== undefined) rows.set(row.name, row); }
      }
      oldRows.set(manifest, rows);
    }
    return oldRows.get(manifest);
  };
  return cases.filter((c) => {
    const stem = c.file.replace(/\.tsx?$/, "");
    const dir = dirname(c.file);
    const touched = [c.file, `${stem}.expected`, `${stem}.dev.expected`].some((f) => paths.has(f))
      || (basename(c.file).startsWith("main.") && [...paths].some((p) => p.startsWith(`${dir}/`)));
    const suite = suiteOf(c);
    const old = suite.manifest === null ? undefined : rowsAt(resolve(suite.dir, suite.manifest ?? "expected.jsonl")).get(c.suiteName);
    return touched || (c.row !== null && !isDeepStrictEqual(old, c.row));
  });
}

/** Run one fixture on Node like the old bless did; returns { code, stdout } or { skip }. */
export function nodeRun(c, shims, scratch, root = TRACE) {
  const reference = suiteOf(c, root).reference ?? "node";
  if (reference !== "node") return { skip: `the suite's reference is ${reference}` };
  const src = readFileSync(c.file, "utf8");
  if (/from\s*["']lith:native:|import\(\s*["']lith:native:/.test(src)) return { skip: "imports lith:native:*, which Node does not have" };
  const dir = mkdtempSync(join(scratch, "case-"));
  const modules = new Map();
  let usesStorage = false, usesAls = false;
  const header = c.directives.includes.map((p) => readFileSync(resolve(dirname(c.file), p), "utf8") + "\n").join("");
  const emit = (file, text) => {
    if (modules.has(file)) return modules.get(file);
    const data = file.endsWith(".json");
    const out = join(dir, `module-${modules.size}.${data ? "json" : "mjs"}`);
    modules.set(file, out);
    if (data) { writeFileSync(out, text); return out; } // Node reads it as it is
    const unshimmed = [...text.matchAll(/["']lith:([a-z-]+)["']/g)].map((m) => m[1]).find((n) => !shims.LITH_NODE_MODULES.includes(n));
    if (unshimmed !== undefined) throw Object.assign(new Error("skip"), { skip: `lith:${unshimmed} has no Node implementation (not in packages/host-node/src/lith; ${relative(TRACE, file)})` });
    // As Node reads the file, for a program can print the source text of its functions. Decorators and what else Node cannot read is compiled.
    let output;
    const decorators = shims.decoratorOptions(ts, text, { fileName: file });
    try { if (Object.keys(decorators).length === 1) output = stripTypeScriptTypes(text); } catch { /* syntax that has to be compiled, or an error that the compiler reports */ }
    if (output === undefined) {
      const js = ts.transpile(text, { ...decorators, ...TRANSPILE });
      const errors = (js.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
      if (errors.length) throw new Error(`transpile error: ${errors[0].text}`);
      output = js.outputText;
    }
    usesAls ||= /\bAsyncLocalStorage\b/.test(text);
    usesStorage ||= /\b(localStorage|sessionStorage)\b|["']lith:storage["']/.test(text);
    for (const node of ts.importSpecifiers("module.js", output).reverse()) {
      const spec = node.text;
      const shim = shimPath(spec, shims);
      if (shim === undefined && !relativeImport(spec)) continue;
      const dep = shim ?? ts.resolveImport(spec, file)?.resolvedFileName;
      if (!dep) throw new Error(`${file}: cannot resolve local import ${JSON.stringify(spec)}`);
      const target = shim ?? emit(resolve(dep), readFileSync(dep, "utf8"));
      output = output.slice(0, node.end - 1 - spec.length) + pathToFileURL(target).href + output.slice(node.end - 1);
    }
    if (output.includes("Worker")) {
      const tree = ts.parse(file, output);
      const entries = [];
      const visit = node => {
        const entry = workerEntry(node, tree);
        if (entry) entries.push(entry);
        node.forEachChild(visit);
      };
      visit(tree);
      for (const entry of entries.reverse()) {
        const dep = ts.resolveImport(entry.text, file)?.resolvedFileName;
        if (!dep) throw new Error(`${file}: cannot resolve worker ${entry.text}`);
        const url = pathToFileURL(emit(resolve(dep), readFileSync(dep, "utf8"))).href;
        output = output.slice(0, entry.getStart(tree)) + JSON.stringify(url) + output.slice(entry.end);
      }
    }
    writeFileSync(out, output);
    return out;
  };
  let entry;
  try { entry = emit(c.file, header + src); } catch (e) { if (e.skip) return { skip: e.skip }; throw e; }
  const main = join(dir, "main.mjs");
  writeFileSync(main, (usesAls ? `import ${JSON.stringify(pathToFileURL(join(SHIMS, "als.mjs")).href)};\n` : "")
    + `import * as m from './${basename(entry)}';\nif (typeof m.main === 'function') m.main();\n`);
  let cwd = LITH;
  if (src.includes("out/tmp/")) {
    cwd = join(dir, "cwd");
    mkdirSync(join(cwd, "out/tmp", basename(c.file).replace(/\.tsx?$/, "")), { recursive: true });
  }
  const args = [...c.directives.nodeFlags, ...(usesStorage || c.directives.nodeFlags.length ? ["--no-warnings"] : []),
    ...(usesStorage ? [`--localstorage-file=${join(dir, "localstorage.db")}`] : []), main];
  const r = spawnSync(process.execPath, args, { cwd, env: { ...process.env, LC_ALL: "C.UTF-8", TZ: c.directives.tz ?? "UTC", LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" }, maxBuffer: 256 * 1024 * 1024, timeout: c.timeoutMs });
  if (r.error) throw r.error;
  const unmapped = (r.stderr ?? Buffer.alloc(0)).toString("utf8").split("\n").filter((l) => l.startsWith(shims.UNMAPPED_MARK + " ")).map((l) => l.slice(shims.UNMAPPED_MARK.length + 1));
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, signal: r.signal, unmapped };
}

/** The line Node reports an uncaught error with, as `Name: message`: the first one after the caret under the source line. */
export function nodeUncaught(stderr) {
  const lines = stderr.split("\n");
  const caret = lines.findIndex((l) => /^\s*\^+\s*$/.test(l));
  const line = lines.slice(caret + 1).find((l) => caret >= 0 ? l.trim() !== "" : /^\w*(?:Error|Exception)\b/.test(l));
  // Node adds `[CODE]` after the name, and ` {` when the error has properties of its own
  return line?.replace(/^(\w+) \[\w+\]:/, "$1:").replace(/ \{$/, "");
}

/** First differing line of two stdouts (each cut to 100 bytes), for the finding text. */
function firstDiff(want, got) {
  const a = want.toString("utf8").split("\n"), b = got.toString("utf8").split("\n");
  const i = a.findIndex((l, k) => l !== b[k]);
  const at = i < 0 ? Math.min(a.length, b.length) : i;
  return `\n  line ${at + 1} expected ${JSON.stringify((a[at] ?? "<eof>").slice(0, 100))}\n  line ${at + 1} Node     ${JSON.stringify((b[at] ?? "<eof>").slice(0, 100))}`;
}

function main() {
  admit();
  const args = options(process.argv.slice(2), ["base", "only"], ["check", "node"]);
  if (!args.check || (args.only !== undefined && !args.node)) { console.error("usage: node tools/corpus/reference.mjs --check [--node [--base <ref> | --only <name,…>]]"); process.exit(2); }
  return (async () => {
    const shims = await import("./shims.mjs");
    if (!existsSync(SHIMS)) { console.error(`NOT RUN: missing ${SHIMS} (the lith:* implementations of the Node reference; needed for the src hash)`); process.exit(2); }
    const cases = discoverCases(TRACE);
    const findings = staticFindings(cases, shims);
    const wpt = wptCases(shims);
    findings.push(...wpt.findings);
    console.log(`reference: ${cases.length} programs + ${wpt.cases.length} WPT; checked src hash, @deviation, manifest and the list of deviations, ${findings.length} problems`);
    if (args.node) {
      let sha;
      try { sha = mergeBase(LITH, args.base); }
      catch (e) { console.error(`NOT RUN: cannot compute the merge base (${e.message}), so new / changed fixtures cannot be selected`); process.exit(2); }
      const only = args.only !== undefined ? new Set(args.only.split(",")) : undefined;
      const chosen = only ? cases.filter((c) => only.has(c.name)) : changedCases(cases, sha);
      const picked = chosen.filter((c) => c.directives.deviation == null);
      if (only) {
        const selected = new Set(picked.map(c => c.name));
        for (const name of only) if (!selected.has(name)) findings.push(`--only: no comparable case named ${JSON.stringify(name)}`);
      }
      const scratch = mkdtempSync(join(tmpdir(), "lith-reference-"));
      let compared = 0;
      const otherReports = [];
      const skipped = [];
      try {
        for (const c of picked) {
          let r;
          try { r = nodeRun(c, shims, scratch); } catch (e) { findings.push(`${c.name}: cannot build the Node reference (${e.message})`); continue; }
          if (r.skip) {
            const reason = `${c.name} (${r.skip})`;
            skipped.push(reason);
            if (only || (suiteOf(c).reference ?? "node") === "node") findings.push(reason);
            continue;
          }
          if (r.unmapped.length > 0) { findings.push(`${c.name}: uses APIs the Node reference cannot map (${[...new Set(r.unmapped)].join("; ")}), so it cannot be compared with Node: a lith-only program needs @deviation`); continue; }
          compared++;
          const stem = c.file.replace(/\.tsx?$/, "");
          const want = existsSync(`${stem}.expected`) ? readFileSync(`${stem}.expected`) : undefined;
          const exit = c.row?.exit ?? 0;
          if (r.signal || r.code === null) findings.push(`${c.name}: Node timed out or was killed by a signal (${r.signal ?? "timeout"})`);
          else if (want === undefined) findings.push(`${c.name}: no ${basename(stem)}.expected`);
          else if (!want.equals(r.stdout)) findings.push(`${c.name}: .expected differs byte for byte from the stdout of Node ${process.version} (the expectation of a non-deviation fixture must be Node's output)${firstDiff(want, r.stdout)}`);
          else if (r.code !== exit) findings.push(`${c.name}: Node exit code ${r.code}, manifest row exit ${exit}`);
          else if (c.row?.uncaught != null) {
            const node = nodeUncaught(r.stderr.toString("utf8")), listed = c.row.uncaught.replace(/^Uncaught /, "");
            if (node !== listed) otherReports.push(`${c.name}: manifest ${JSON.stringify(listed)}, Node ${JSON.stringify(node ?? null)}`);
          }
        }
      } finally { rmSync(scratch, { recursive: true, force: true }); }
      console.log(`reference --node: merge base ${sha.slice(0, 9)}; ${picked.length} new / changed non-deviation fixtures, ${compared} compared, ${skipped.length} not comparable`);
      for (const s of skipped) console.log(`  not compared: ${s}`);
      // Listed, not judged: which of these are accepted deviations is not decided yet
      for (const s of otherReports) console.log(`  first line of the uncaught error differs (listed only, not failing): ${s}`);
    }
    for (const f of findings) console.error(f);
    await end(findings.length === 0 ? 0 : 1);
  })();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

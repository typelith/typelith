#!/usr/bin/env node
// lapis-ir-audit.mjs — The @lapisui/kit gallery release IR audit.
//
//   node tools/lapis/lapis-ir-audit.mjs [--lib <liblith.a>; default: the project resolves its own, like `lith build`] [--out <dir>] [--jobs N]      build the gallery (§3 command), then audit
//   node tools/lapis/lapis-ir-audit.mjs --ll-dir <dir>                                     audit an existing `--emit ll` directory
//     [--json <report.json>]           write the full report (default: stdout table only)
//     [--baseline <report.json>]       compare with a saved report (tools/lapis/ir-audit-baseline.json)
//     [--check]                        exit 1 when an enforced target is not met, or any target value got worse than
//                                      the baseline (REGRESSED); PENDING / NOT-AVAILABLE targets never pass silently,
//                                      they are printed and listed in the report
//     [--enforce <id,...|all>]         make targets enforced (default: the `enforced` column of TARGETS below)
//     [--escape <escape.json>]         the escape report (`lith inspect facts --escape --json`); absent → the
//                                      escape-based target is NOT-AVAILABLE
//     [--all-functions]                include every function of the Lapis scope in the JSON (large)
//
// Build: `packages/lapis-kit/test/consumer.mjs` links the gallery's node_modules, then in packages/lapis-kit/test/native
// `lith build --release --jobs 4 --project tsconfig.json --lib <lapis liblith.a> --emit ll -o <out>`.
// The out directory is wiped first (stale units from an earlier build would be counted); it must be empty, missing, or
// carry this tool's marker file.
//
// Counting rules and the symbol / module mapping are in tools/lapis/ir-audit-parse.mjs (compiler symbols and debug
// metadata only, never name prefixes). Function `lines` = lines strictly between `define … {` and its closing `}`; unit
// `lines` = lines of the .ll file.
//
// Escape report input: `lith inspect facts --escape --json` (packages/compiler/src/mir/analysis/escape-report.ts is the
// producer and the authority on the fields). The CLI envelope `{ schemaVersion: 1, result: <report> }` or
// the bare report are accepted; an unknown `schema` is an error:
//   {
//     "schema": "lith.escape-report.v1",
//     "sites": [{
//       "module": "<ModuleKey>",            // where the allocation is written, e.g. "lapis-ui-gallery:main.ts"
//       "function": "<declPath>",           // DISubprogram name of the function it is written in
//       "defKey": "<DefKey>", "instance": "<DefKey>",   // written in / ended up in (differs when inlined)
//       "line": 12, "column": 5,            // 1-based, UTF-16 columns (same as the line tables); null without a site
//       "kind": "object-literal" | "class-new" | "array-literal" | "closure" | "object-rest",
//       "fate": "sroa" | "removed" | "stack" | "heap",
//       "reason": null | "escapes" | "cap-exceeded" | "materialized-rest" | "not-eligible" | "not-analyzed",
//       "via": "return" | "throw" | "global" | "field-store" | "capture" | "coro-save" | "callee-param" | "dynamic-call"
//            | "runtime-call" | "block-arg" | "cross-iteration" | "condition" | "operand",   // reason "escapes"
//       "callee": "<DefKey>", "param": 0,   // via callee-param
//       "cap": "<cap name>", "limit": 32, "need": 40,      // reason cap-exceeded
//       "detail": "<…>",                    // reason not-eligible
//       "argument": { "callee": "<DefKey>" | null, "param": 0 },   // the MIR₁ allocation was a direct call argument
//       "emitted": true                     // the instance is emitted; only emitted sites are counted
//     }]
//   }
//   reason is null exactly when fate is not "heap". The compiler is Lapis-blind, so this tool derives "component-props":
//   an object-literal written in the Lapis scope that MIR₁ passes directly as a call argument (`argument` set; a superset
//   of JSX props). The rules allow heap component props only for "dynamic-component" (via dynamic-call), "shape-cap"
//   (cap SHAPE_SPEC_CAP, > 8 shapes) and "stored-to-heap" (via field-store / global); everything else counts against
//   target `escape-props-heap`.
import { options } from "../lib/cli.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { METRICS, RT, addInto, callsTo, defKey, functionMetrics, parseUnit, resolveProgram, splitModuleKey, zeroMetrics } from "./ir-audit-parse.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import { end } from "../lib/end.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MARKER = ".lapis-ir-audit";

/** Report groups, by exact package / ModuleKey. `lapis-related` is the total of all modules of Lapis. */
export const GROUPS = [
  { id: "@lapisui/primitives", packages: ["@lapisui/primitives"] },
  { id: "@lapisui/kit", packages: ["@lapisui/kit"] },
  { id: "gallery", packages: ["lapis-ui-gallery"] },
  { id: "lapis", packages: ["@lapisui/core"] },
  { id: "lapis-related", packages: ["@lapisui/primitives", "@lapisui/kit", "lapis-ui-gallery", "@lapisui/core", "@lapisui/compiler"], modules: ["lith:native:lapis"] },
];
const SCOPE = GROUPS.find(g => g.id === "lapis-related");
const GALLERY = GROUPS.find(g => g.id === "gallery");
const SHARED = "@lapisui/primitives:src/components/shared.ts";
const DOM = "@lapisui/core:src/host/native/session.ts";
/** Functions reported individually. */
export const WATCHED = [defKey(SHARED, "part"), defKey(SHARED, "mergeStyle"), defKey(SHARED, "ariaProps"), defKey(DOM, "applyPredicates")];
export const CDP = defKey("std:src/values/object.ts", "__rt_copyDataProperties");
export const ELEMENT_VIEW = defKey("@lapisui/core:src/runtime/runtime.ts", "ElementView");
const SUBSTRING = defKey("std:src/text/string.ts", "String$substring");
/** Effect constructors whose call sites the audit tracks (lapis adds them); matched by package + declaration path. */
export const EFFECTS = [{ pkg: "@lapisui/core", declPath: "attrEffect" }, { pkg: "@lapisui/core", declPath: "styleEffect" }];
const ALLOWED_PROPS_HEAP = new Set(["dynamic-component", "shape-cap", "stored-to-heap"]);
const FATES = ["sroa", "removed", "stack", "heap"], KINDS = ["object-literal", "class-new", "array-literal", "closure", "object-rest"];
const REASONS = ["escapes", "cap-exceeded", "materialized-rest", "not-eligible", "not-analyzed"];
/** The category of a heap component-props site. */
function propsCategory(s) {
  if (s.reason === "escapes" && s.via === "dynamic-call") return "dynamic-component";
  if (s.reason === "escapes" && (s.via === "field-store" || s.via === "global")) return "stored-to-heap";
  if (s.reason === "cap-exceeded" && s.cap === "SHAPE_SPEC_CAP") return "shape-cap";
  return s.reason === "escapes" ? `escapes via ${s.via}` : s.reason === "cap-exceeded" ? `cap-exceeded ${s.cap}` : s.reason;
}

/**
 * Hard targets. `value(report)` returns a number (lower is better; target is `<= goal(report)`), or a string status
 * when the IR cannot measure it. `enforced: false` = PENDING until the work behind it lands; flip it (or pass --enforce)
 * in the same change that makes it pass.
 */
export const TARGETS = [
  { id: "shared-helpers", enforced: false, plan: "11,851 lines / 275 pget / 219 str_eq",
    title: "@lapisui/primitives part() / mergeStyle() / ariaProps() physically deleted (lines of all their clones)",
    value: r => ["part", "mergeStyle", "ariaProps"].reduce((n, f) => n + (r.functions[defKey(SHARED, f)]?.lines ?? 0), 0), goal: () => 0 },
  { id: "shared-tuple-chains", enforced: false, plan: "19 + 19",
    title: "shared.ts as-const tuple guard chains + their per-element equality checks",
    value: r => { const u = r.units.find(x => x.module === SHARED); return u ? u.tupleChains + u.tupleChecks : 0; }, goal: () => 0 },
  { id: "element-view", enforced: false, plan: "one per built-in element",
    title: "ElementView construction sites (heap allocs + alloc.stack) in the Lapis scope",
    value: r => r.elementView.tyid === null ? 0 : r.elementView.sites, goal: () => 0 },
  { id: "effects-per-element", enforced: false, plan: "~110 style + ~30 attr",
    title: "runtime Effects per built-in element == reactive attributes (runtime metric; IR shows attrEffect/styleEffect sites only)",
    value: () => "NOT-MEASURABLE", goal: () => 0 },
  { id: "apply-predicates-scan", enforced: false, plan: "indexOf / substring per attribute change",
    title: "applyPredicates indexOf / substring calls (lithrt_string_index_of + String$substring)",
    value: r => r.calls.applyPredicatesScan, goal: () => 0 },
  { id: "gallery-props-slot-new", enforced: false, plan: "136 (gallery main.ts)",
    title: "gallery slot_new (proxy for heap JSX props; goal = escape-attributed allowed exceptions, 0 without --escape)",
    value: r => r.groups.gallery.slotNew, goal: r => r.escape?.allowedPropsHeapIn?.gallery ?? 0 },
  { id: "components-pget", enforced: false, plan: "1,688",
    title: "lith_pget calls in @lapisui/primitives + @lapisui/kit",
    value: r => r.groups["@lapisui/primitives"].pget + r.groups["@lapisui/kit"].pget, goal: () => 0 },
  { id: "props-t-intrusion", enforced: false, plan: "draft required Props<T> everywhere",
    title: "Props<T> annotations in user / component code (source-level, not visible in IR)",
    value: () => "NOT-MEASURABLE", goal: () => 0 },
  { id: "escape-props-heap", enforced: false, plan: "-",
    title: "component-props sites left on the heap without an allowed reason (needs --escape)",
    value: r => r.escape === null ? "NOT-AVAILABLE" : r.escape.disallowedPropsHeap, goal: () => 0 },
];

/** The audited build. Returns the command line it ran (or `{ command, escapeReport }` when `escape` is requested). */
export function buildGallery(out, lib, jobs, { escape = false } = {}) {
  if (existsSync(out)) {
    const entries = readdirSync(out);
    if (entries.length > 0 && !entries.includes(MARKER)) throw new Error(`${out} is not empty and is not a lapis-ir-audit output (no ${MARKER}); pick another --out`);
    rmSync(out, { recursive: true, force: true });
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, MARKER), "");
  const consumer = spawnSync(process.execPath, [join(LITH, "packages/lapis-kit/test/consumer.mjs")], { stdio: "inherit" });
  if (consumer.status !== 0) throw new Error(`consumer.mjs exited ${consumer.status}`);
  const project = join(LITH, "packages/lapis-kit/test/native");
  const argv = escape
    ? ["inspect", "facts", "--escape", "--json", "--jobs", String(jobs), "--project", "tsconfig.json",
        ...(lib === undefined ? [] : ["--lib", lib]), "-o", out]
    : ["build", "--release", "--jobs", String(jobs), "--project", "tsconfig.json",
        ...(lib === undefined ? [] : ["--lib", lib]), "--emit", "ll", "-o", out];
  const r = spawnSync(nativeLith(), argv, escape
    ? { cwd: project, encoding: "utf8", maxBuffer: 128 << 20, stdio: ["ignore", "pipe", "inherit"] }
    : { cwd: project, stdio: "inherit" });
  if (r.status !== 0) throw new Error(`lith ${escape ? "inspect facts" : "build"} exited ${r.status ?? r.signal}`);
  const command = `(cd packages/lapis-kit/test/native && lith ${argv.map(a => isAbsolute(a) && !relative(LITH, a).startsWith("..") ? relative(project, a) : a).join(" ")})`;
  if (!escape) return command;
  return { command, escapeReport: JSON.parse(r.stdout) };
}

const inScope = (g, u) => g.packages.includes(u.pkg) || (g.modules ?? []).includes(u.moduleKey);

/** Summarise an escape report (shape in the file header); `json` may be the CLI envelope. */
export function summariseEscape(json) {
  if (json?.schemaVersion === 1 && json.result !== undefined) json = json.result;
  if (json?.schema !== "lith.escape-report.v1" || !Array.isArray(json.sites)) throw new Error(`escape report: expected schema "lith.escape-report.v1" with a sites array`);
  const byKindFate = Object.fromEntries([...KINDS, "component-props"].map(k => [k, Object.fromEntries(FATES.map(f => [f, 0]))]));
  const heapReasons = Object.fromEntries(REASONS.map(r => [r, 0]));
  const heapVia = {}, propsHeap = {};
  let disallowed = 0, counted = 0;
  const allowedIn = { gallery: 0 };
  for (const [i, s] of json.sites.entries()) {
    if (!KINDS.includes(s.kind) || !FATES.includes(s.fate)) throw new Error(`escape report site ${i}: bad kind/fate ${s.kind}/${s.fate}`);
    if ((s.fate === "heap") !== (s.reason !== null && s.reason !== undefined)) throw new Error(`escape report site ${i}: reason must be set exactly for heap sites`);
    if (s.fate === "heap" && !REASONS.includes(s.reason)) throw new Error(`escape report site ${i}: unknown reason ${s.reason}`);
    if (typeof s.module !== "string" || typeof s.function !== "string") throw new Error(`escape report site ${i}: module / function missing`);
    if (s.emitted === false) continue;
    counted++;
    byKindFate[s.kind][s.fate]++;
    if (s.fate === "heap") {
      heapReasons[s.reason]++;
      const key = s.reason === "escapes" ? `escapes via ${s.via}` : s.reason === "cap-exceeded" ? `cap-exceeded ${s.cap}` : s.reason === "not-eligible" ? `not-eligible ${s.detail}` : s.reason;
      heapVia[key] = (heapVia[key] ?? 0) + 1;
    }
    const pkg = splitModuleKey(s.module).pkg;
    if (s.kind !== "object-literal" || s.argument === undefined || !SCOPE.packages.includes(pkg)) continue;
    byKindFate["component-props"][s.fate]++;
    if (s.fate !== "heap") continue;
    const category = propsCategory(s);
    propsHeap[category] = (propsHeap[category] ?? 0) + 1;
    if (!ALLOWED_PROPS_HEAP.has(category)) disallowed++;
    else if (GALLERY.packages.includes(pkg)) allowedIn.gallery++;
  }
  return { sites: counted, byKindFate, heapReasons, heapVia, propsHeap, disallowedPropsHeap: disallowed, allowedPropsHeapIn: allowedIn };
}

/** Audit a directory of `.ll` units. */
export function audit(dir, { allFunctions = false, escape = null } = {}) {
  const files = readdirSync(dir).filter(f => f.endsWith(".ll")).sort();
  if (files.length === 0) throw new Error(`${dir}: no .ll units`);
  const units = files.map(f => parseUnit(f, readFileSync(join(dir, f), "utf8")));
  const ctx = resolveProgram(units);
  if (ctx.unclassifiedProps.length > 0) throw new Error(`property-table entries not matching sym.prop: ${ctx.unclassifiedProps.slice(0, 5).join(", ")}`);
  ctx.cdpKey = CDP;
  const tyid = ctx.tyidOf(ELEMENT_VIEW);
  ctx.elementViewTyid = tyid;
  const groups = Object.fromEntries(GROUPS.map(g => [g.id, zeroMetrics()]));
  const unitRows = [], functions = {}, top = [];
  const effects = Object.fromEntries(EFFECTS.map(e => [e.declPath, { defined: false, sites: 0 }]));
  const ev = { classDefKey: ELEMENT_VIEW, tyid: tyid ?? null, sites: 0, byModule: {} };
  let noDebug = 0;
  for (const u of ctx.modules) {
    if (!u.hasDebug) noDebug++;
    const total = zeroMetrics();
    const scoped = inScope(SCOPE, u);
    for (const f of u.functions) {
      const m = functionMetrics(f, ctx);
      addInto(total, m);
      if (!scoped) continue;
      for (const e of EFFECTS) effects[e.declPath].sites += callsTo(f, ctx, o => o.declPath === e.declPath && splitModuleKey(o.moduleKey).pkg === e.pkg);
      if (m.elementView > 0) { ev.sites += m.elementView; ev.byModule[u.moduleKey] = (ev.byModule[u.moduleKey] ?? 0) + m.elementView; }
      const key = f.defKey ?? `${u.moduleKey}#<no-subprogram:${f.linkage}>`;
      if (allFunctions || WATCHED.includes(key)) {
        const row = functions[key] ?? { clones: 0, ...zeroMetrics() };
        row.clones++;
        addInto(row, m);
        functions[key] = row;
      }
      top.push({ function: key, ...m });
    }
    total.lines = u.lines;
    for (const g of GROUPS) if (inScope(g, u)) addInto(groups[g.id], total);
    unitRows.push({ module: u.moduleKey, file: u.file, scope: scoped, ...total });
  }
  for (const o of ctx.owner.values()) for (const e of EFFECTS) {
    if (o.declPath === e.declPath && splitModuleKey(o.moduleKey).pkg === e.pkg) effects[e.declPath].defined = true;
  }
  let scan = 0;
  for (const f of ctx.byKey.get(defKey(DOM, "applyPredicates")) ?? []) scan += (f.calls.get(RT.indexOf) ?? 0) + callsTo(f, ctx, o => o.defKey === SUBSTRING);
  top.sort((a, b) => b.pget - a.pget || a.function.localeCompare(b.function));
  unitRows.sort((a, b) => a.module.localeCompare(b.module));
  return {
    schema: "lith.lapis-ir-audit.v1",
    source: { llDir: dir, units: files.length, moduleUnits: ctx.modules.length, supportUnits: ctx.support.size, moduleUnitsWithoutDebug: noDebug },
    definitions: { metrics: METRICS, functionLines: "lines strictly between define and its closing brace", unitLines: "lines of the .ll file",
      pget: "calls to sym.prop('get', name) entries of prog_props_get", phas: "calls to sym.prop('has', name) entries", pset: "calls to sym.prop('set', name) entries of prog_props_set",
      cdp: `calls resolving to ${CDP}`, elementView: `lithrt_gc_alloc / lithrt_slot_new with the type id of ${ELEMENT_VIEW}, plus alloc.stack objects of it`,
      tupleChains: "emit/functions/m5-type-check.ts tuple guards (distinct tuple.fail targets)", tupleChecks: "string / strict equality calls inside those guards" },
    groups, units: unitRows, functions,
    topFunctions: top.slice(0, 30),
    calls: { effects, applyPredicatesScan: scan, applyPredicatesPresent: ctx.byKey.has(defKey(DOM, "applyPredicates")) },
    elementView: ev,
    escape,
  };
}

/** One record per line, including --all-functions. Keep nested sections readable. */
export function serializeReport(report) {
  function render(value, indent) {
    if (value === null || typeof value !== "object" ||
        Object.values(value).every(v => v === null || typeof v !== "object")) return JSON.stringify(value);
    const array = Array.isArray(value);
    const inner = indent + " ";
    const rows = Object.entries(value).map(([k, v]) =>
      inner + (array ? "" : JSON.stringify(k) + ": ") + render(v, inner));
    return (array ? "[" : "{") + "\n" + rows.join(",\n") + "\n" + indent + (array ? "]" : "}");
  }
  return render(report, "") + "\n";
}

/** Evaluate the targets. Returns rows with status MET / PENDING / FAIL / REGRESSED / NOT-AVAILABLE / NOT-MEASURABLE. */
export function evaluate(report, baseline, enforce) {
  return TARGETS.map(t => {
    const value = t.value(report), goal = t.goal(report);
    // enforce: undefined → the table's `enforced` column; "all"; or a Set of ids added on top of the table.
    const enforced = t.enforced || enforce === "all" || (enforce instanceof Set && enforce.has(t.id));
    const base = baseline?.targets?.find(b => b.id === t.id)?.value;
    let status;
    if (typeof value === "string") status = enforced ? "FAIL" : value;
    else if (typeof base === "number" && value > base) status = "REGRESSED";
    else if (value <= goal) status = "MET";
    else status = enforced ? "FAIL" : "PENDING";
    return { id: t.id, title: t.title, plan: t.plan, value, goal, baseline: base ?? null, enforced, status };
  });
}

function table(report, rows, baseline) {
  const out = [];
  const cols = ["lines", "pget", "phas", "pset", "cdp", "strEq", "strictEq", "slotNew", "gcAlloc", "cgCall"];
  const fmt = (label, m, b) => [label.padEnd(44), ...cols.map(k => {
    const d = b && typeof b[k] === "number" && b[k] !== m[k] ? `(${m[k] - b[k] > 0 ? "+" : ""}${m[k] - b[k]})` : "";
    return (String(m[k]) + d).padStart(k === "lines" ? 16 : 11);
  })].join("");
  out.push(["group / function".padEnd(44), ...cols.map(k => k.padStart(k === "lines" ? 16 : 11))].join(""));
  const shared = report.units.find(u => u.module === SHARED);
  if (shared) out.push(fmt("shared.ts", shared, baseline?.units?.find(u => u.module === SHARED)));
  for (const k of WATCHED) {
    const f = report.functions[k];
    out.push(f ? fmt(`  ${k.slice(k.indexOf("#") + 1)}${f.clones > 1 ? ` x${f.clones}` : ""}`, f, baseline?.functions?.[k]) : `  ${k}: not present`);
  }
  for (const g of GROUPS) out.push(fmt(g.id, report.groups[g.id], baseline?.groups?.[g.id]));
  out.push("");
  const e = report.calls.effects;
  out.push(`ElementView (tyid ${report.elementView.tyid ?? "absent"}) construction sites: ${report.elementView.sites}; ` +
    Object.entries(e).map(([n, v]) => `${n}: ${v.defined ? v.sites + " call sites" : "NOT-PRESENT"}`).join("; ") +
    `; applyPredicates scan calls: ${report.calls.applyPredicatesPresent ? report.calls.applyPredicatesScan : "function not present"}`);
  out.push(`shared.ts tuple guards: ${shared ? `${shared.tupleChains} chains / ${shared.tupleChecks} element checks` : "module not present"}; stack objects in scope: ${report.groups["lapis-related"].stackObjects}; allocas: ${report.groups["lapis-related"].allocas}`);
  out.push(report.escape === null ? "escape report: NOT-AVAILABLE (pass --escape <lith inspect facts --escape --json>)"
    : `escape report: ${report.escape.sites} sites; component-props heap without allowed reason: ${report.escape.disallowedPropsHeap}`);
  out.push("");
  out.push("Targets:");
  for (const r of rows) out.push(`  ${r.status.padEnd(14)} ${r.id.padEnd(24)} value ${String(r.value).padEnd(14)} goal <= ${r.goal}${r.baseline !== null ? `  baseline ${r.baseline}` : ""}  [${r.owner}${r.enforced ? ", enforced" : ", pending"}] ${r.title}`);
  return out.join("\n");
}

export function normalizeAuditArgv(argv) {
  return argv.map((arg, i) => arg === "--escape" && (i + 1 >= argv.length || argv[i + 1].startsWith("-")) ? "--escape=auto" : arg);
}

async function main() {
  const o = options(normalizeAuditArgv(process.argv.slice(2)), ["lib", "out", "jobs", "ll-dir", "json", "baseline", "enforce", "escape"], ["check", "all-functions"]);
  let dir = o["ll-dir"], command = null, builtEscape = null;
  const autoEscape = o.escape === "auto";
  if (dir === undefined) {
    dir = resolve(o.out ?? join(process.env.TMPDIR ?? tmpdir(), "lapis-ir-audit-ll"));
    const built = buildGallery(dir, o.lib === undefined ? undefined : resolve(o.lib), Number(o.jobs ?? 4), { escape: autoEscape });
    if (autoEscape) ({ command, escapeReport: builtEscape } = built);
    else command = built;
  } else if (autoEscape) {
    throw new Error("--ll-dir requires --escape <escape.json> when escape facts are requested");
  }
  const escape = builtEscape ? summariseEscape(builtEscape) : o.escape ? summariseEscape(JSON.parse(readFileSync(o.escape, "utf8"))) : null;
  const report = audit(resolve(dir), { allFunctions: o["all-functions"], escape });
  report.source.command = command;
  const git = spawnSync("git", ["-C", LITH, "rev-parse", "HEAD"], { encoding: "utf8" });
  report.source.commit = git.status === 0 ? git.stdout.trim() : null;
  const baseline = o.baseline ? JSON.parse(readFileSync(o.baseline, "utf8")) : undefined;
  if (baseline !== undefined && baseline.schema !== report.schema) throw new Error(`baseline schema ${baseline.schema} != ${report.schema}`);
  const enforce = o.enforce === undefined ? undefined : o.enforce === "all" ? "all" : new Set(o.enforce.split(","));
  if (enforce instanceof Set) for (const id of enforce) if (!TARGETS.some(t => t.id === id)) throw new Error(`--enforce: unknown target ${id}`);
  report.targets = evaluate(report, baseline, enforce);
  if (o.json) writeFileSync(o.json, serializeReport(report));
  console.log(table(report, report.targets, baseline));
  const bad = report.targets.filter(r => r.status === "FAIL" || r.status === "REGRESSED");
  const open = report.targets.filter(r => r.status !== "MET" && !bad.includes(r));
  console.log(`\n${report.targets.length - bad.length - open.length} MET, ${open.length} PENDING/NOT-AVAILABLE/NOT-MEASURABLE (not passed), ${bad.length} FAIL/REGRESSED`);
  if (o.check && bad.length > 0) await end(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(`lapis-ir-audit: ${e.message}`); process.exit(2); });
}

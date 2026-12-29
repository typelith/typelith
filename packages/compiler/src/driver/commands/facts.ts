// `lith inspect facts --escape [--json] [<entry.ts> | --project <tsconfig>] [build options]`:
// a release build up to the .ll units with the allocation-fate log on, printed as a report. Offline: no dev session.
// `-o <dir>` keeps the .ll units there (the same build then feeds tools/lapis/lapis-ir-audit.mjs --ll-dir); otherwise they go to
// a temporary directory that is removed.

import type { EscapeReport, EscapeSite } from "../../mir/analysis/escape-report.ts";
import { compareLex } from "../../hir/ids.ts";

export interface FactsRequest {
  readonly escape: boolean;
  /** The `lith build` arguments (without the command word); the caller adds --release and --emit ll. */
  readonly build: readonly string[];
}

const REFUSED = new Set(["--emit", "--from", "--dev", "--run", "--watch", "--inspect", "--inspect-brk", "--all-targets", "--bundle-app"]);

export function factsRequest(argv: readonly string[]): FactsRequest {
  let escape = false;
  const build: string[] = [];
  for (const a of argv) {
    if (a === "--escape") { escape = true; continue; }
    const name = a.startsWith("--") && a.includes("=") ? a.slice(0, a.indexOf("=")) : a;
    if (REFUSED.has(name)) throw new Error(`inspect facts builds --release --emit ll itself; ${name} is not accepted`);
    build.push(a);
  }
  if (!escape) throw new Error("inspect facts needs a fact kind: --escape");
  return { escape, build };
}

/** The sentence form of a heap reason (`escapes via callee-param <DefKey>#k`, `cap exceeded STACK_OBJECT_SLOTS 33 > 32`). */
export function reasonText(s: EscapeSite): string {
  switch (s.reason) {
    case null: return "";
    case "escapes":
      return `escapes via ${s.via}${s.via === "callee-param" ? ` ${s.callee}#${s.param}` : ""}${s.op !== undefined ? ` (${s.op})` : ""}`;
    case "cap-exceeded": return `cap exceeded ${s.cap} ${s.need} > ${s.limit}`;
    case "not-eligible": return `not eligible: ${s.detail}`;
    default: return s.reason;
  }
}

/** Histogram over the emitted sites: kind → fate → count, and heap reason (with `via` / `cap` / `detail`) → count. */
export function escapeHistogram(report: EscapeReport): { byKind: Record<string, Record<string, number>>; heap: Record<string, number>; sites: number } {
  const byKind: Record<string, Record<string, number>> = {};
  const heap: Record<string, number> = {};
  let sites = 0;
  for (const s of report.sites) {
    if (!s.emitted) continue;
    sites++;
    const k = byKind[s.kind] ??= {};
    k[s.fate] = (k[s.fate] ?? 0) + 1;
    if (s.fate !== "heap") continue;
    const key = s.reason === "escapes" ? `escapes via ${s.via}` : s.reason === "cap-exceeded" ? `cap exceeded ${s.cap}`
      : s.reason === "not-eligible" ? `not eligible: ${s.detail}` : s.reason!;
    heap[key] = (heap[key] ?? 0) + 1;
  }
  return { byKind, heap, sites };
}

export function formatEscape(report: EscapeReport): string {
  const h = escapeHistogram(report);
  const out = [`escape report (${report.schema}): ${h.sites} emitted allocation sites (${report.sites.length - h.sites} more in instances not emitted)`];
  for (const kind of Object.keys(h.byKind).sort()) {
    const fates = h.byKind[kind]!;
    out.push(`  ${kind.padEnd(15)} ${Object.keys(fates).sort().map(f => `${f} ${fates[f]}`).join("  ")}`);
  }
  out.push("heap by reason:");
  const heap = Object.keys(h.heap).map((k): [string, number] => [k, h.heap[k]!]);
  for (const [k, n] of heap.sort((a, b) => b[1] - a[1] || compareLex(a[0], b[0]))) out.push(`  ${String(n).padStart(6)}  ${k}`);
  out.push("sites:");
  const rows = report.sites.filter(s => s.emitted).map(s => {
    const where = `${s.module}:${s.line ?? "?"}:${s.column ?? "?"}`;
    const inl = s.instance !== s.defKey ? ` in ${s.instance}` : "";
    return `  ${where} ${s.kind} ${s.fate}${s.fate === "heap" ? ": " + reasonText(s) : s.pass !== undefined ? ` (${s.pass})` : ""} [${s.function}${inl}]`;
  });
  rows.sort();
  out.push(...rows);
  return out.join("\n");
}

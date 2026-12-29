// The native lith as the tools start it: one process for each program. Where the binary is, the environment it gets, and what a
// finished `lith build` says. The binary finds its toolchain (std, shards, clang, the Intl data generator) in its own prefix.

import { realpathSync } from "node:fs";
import { dirname } from "node:path";

import { exec } from "../lib/exec.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

/**
 * The binary of this checkout (tools/lib/native-lith.mjs, which builds it when it is of other sources) and its prefix.
 * { bin, home } or { problem }.
 */
export function locateLith() {
  try {
    const bin = realpathSync(nativeLith());
    return { bin, home: dirname(dirname(bin)) };
  } catch (e) {
    return { problem: e.message };
  }
}

/** `home` goes before a LITH_HOME of the caller: the binary and its prefix belong together. */
export function lithEnv(lith, env = {}) {
  return { ...process.env, ...env, LITH_HOME: lith.home };
}

const CRASH_ONCE = "SIGBUS";

/**
 * `lith build …`, run again once when SIGBUS ends it. Resolves to what `exec` says, plus { retried }.
 * @param {{ bin: string, home: string }} lith
 * @param {string[]} args   after `build`
 */
export async function lithBuild(lith, args, { env, cwd, timeoutMs = 600000 } = {}) {
  const once = () => exec(lith.bin, ["build", ...args], { cwd, env: lithEnv(lith, env), timeoutMs });
  const first = await once();
  if (first.signal !== CRASH_ONCE) return first;
  return { ...(await once()), retried: true };
}

const firstLine = s => String(s).split("\n")[0].slice(0, 400);
const DIAGNOSTIC = /^(.*?):(\d+):(\d+): error ([A-Z][\w:-]*): (.*)$/;
const HIR_DIAGNOSTIC = /^internal error: HIR verification \((.*?)\) ([\w-]+): (.*)$/;
const PHASE = /^(?:frontend (?:phase|cache)|object cache|lith (?:timing|build stats|release stats))/;

/**
 * Why a build did not give an executable: { category, detail, diags?, ice?, full? } with the categories of corpus-run.
 * Undefined when it did. Read from the text of the command line (driver/cli.ts failureText, driver/frontend.ts).
 */
export function buildFailure(r) {
  const lines = r.stderr.split("\n").filter(line => !PHASE.test(line));
  const text = lines.join("\n").trim();
  const full = text.slice(0, 4000);
  if (/tier0 VERIFY mismatch/.test(text)) return { category: "cache-mismatch", detail: firstLine(lines.find(l => l.includes("tier0 VERIFY mismatch"))), full };
  if (r.timedOut) return { category: "tool-timeout", detail: `lith build exceeded ${Math.round(r.ms / 1000)} s` };
  if (r.signal) return { category: "backend-crash", detail: `lith build ended by ${r.signal}`, full };
  if (r.error) return { category: "tool-error", detail: firstLine(r.error.message) };
  if (r.status === 0) return undefined;
  const at = lines.findIndex(line => /^lith: (?:compilation failed|internal compiler error \(ICE\)|emit failed|LLVM failed|link failed)/.test(line));
  const head = at < 0 ? "" : lines[at];
  // the message goes on to the end of the output
  const message = after => [head.slice(head.indexOf(after) + after.length), ...lines.slice(at + 1)].join("\n").trim();
  if (text.includes("lith-intl-datagen was not found")) return { category: "not-run", detail: firstLine(message(": ")) };
  if (head.startsWith("lith: compilation failed")) {
    const diags = lines.flatMap(line => {
      const d = DIAGNOSTIC.exec(line);
      if (d) return [{ code: d[4], message: d[5], file: d[1], line: Number(d[2]) }];
      const h = HIR_DIAGNOSTIC.exec(line);
      return h ? [{ code: `HIRVERIFY:${h[2]}`, message: h[3] }] : [];
    });
    return diags.length ? { category: "fe-reject", diags, full } : { category: "fe-crash", detail: firstLine(text), full };
  }
  if (head.startsWith("lith: internal compiler error (ICE)")) return { category: "ice", ice: true, detail: firstLine(message(": ")), full: message(": ").slice(0, 4000) };
  if (head.startsWith("lith: emit failed")) return { category: "ice", ice: false, detail: firstLine(message(": ")), full: message(": ").slice(0, 4000) };
  if (head.startsWith("lith: LLVM failed")) return { category: "llvm", detail: firstLine(message(": ")), full: message(": ").slice(0, 4000) };
  if (head.startsWith("lith: link failed")) {
    const rest = lines.slice(at);
    const key = rest.slice(1).find(line => /undefined symbol|error:/.test(line)) ?? rest[1] ?? head;
    return { category: "link", detail: key.trim().slice(0, 400), full: rest.join("\n").slice(0, 4000) };
  }
  // 2 is a usage error or a missing capability, not something the program did
  if (r.status === 2) return { category: "tool-error", detail: firstLine(text) };
  return { category: "fe-crash", detail: firstLine(text || `exit ${r.status}`), full };
}

/** What a build under LITH_TIMING=1 and LITH_BUILD_STATS=1 says of itself: stage times, cache hits, object bytes, release passes. */
export function buildStats(stderr) {
  const times = {}, cache = {};
  let objBytes, release;
  for (const line of stderr.split("\n")) {
    if (line.startsWith("lith timing: ")) {
      for (const m of line.matchAll(/(\w+) (\d+) ms/g)) times[m[1]] = Number(m[2]);
    } else if (line.startsWith("frontend cache: ")) {
      const m = /tir (\d+)\/(\d+), hir (\d+)\/(\d+)/.exec(line);
      if (m) Object.assign(cache, { tir: { hits: +m[1], lookups: +m[2] }, hir: { hits: +m[3], lookups: +m[4] } });
    } else if (line.startsWith("object cache: obj ")) {
      const m = /(\d+)\/(\d+)/.exec(line);
      if (m) cache.obj = { hits: +m[1], lookups: +m[2] };
    } else if (line.startsWith("lith build stats: objBytes ")) objBytes = Number(line.slice("lith build stats: objBytes ".length));
    else if (line.startsWith("lith release stats: ")) release = JSON.parse(line.slice("lith release stats: ".length));
  }
  return { times, cache, objBytes, release };
}


/**
 * The front end alone: `lith check` of one program, with every module's HIR verified.
 * Resolves to { outcome: "ok" }, { outcome: "rejected", diags } or { outcome: "crash", error }.
 */
export async function lithCheck(lith, file, { env, cwd, timeoutMs = 180000 } = {}) {
  const r = await exec(lith.bin, ["check", file], { cwd, env: lithEnv(lith, { LITH_VERIFY_HIR: "1", ...env }), timeoutMs });
  const failure = buildFailure(r);
  if (failure === undefined) return { outcome: "ok" };
  if (failure.category === "fe-reject") return { outcome: "rejected", diags: failure.diags };
  return { outcome: "crash", error: failure.category === "tool-timeout" ? "front end timeout" : failure.detail };
}

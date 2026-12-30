// The order of versions as npm and Cargo define it, for what a package says it needs of the toolchain.

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/;

/** Negative, 0 or positive. Undefined when one of them is no such version: a toolchain built in a checkout is called "dev". */
export function compareVersions(a: string, b: string): number | undefined {
  const x = VERSION.exec(a), y = VERSION.exec(b);
  if (!x || !y) return undefined;
  for (const i of [1, 2, 3]) if (x[i] !== y[i]) return Number(x[i]) - Number(y[i]);
  const p = x[4]?.split(".") ?? [], q = y[4]?.split(".") ?? [];
  // 1.0.0-x comes before 1.0.0
  if (!p.length || !q.length) return q.length - p.length;
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const s = p[i]!, t = q[i]!, m = /^\d+$/.test(s), n = /^\d+$/.test(t);
    if (s === t) continue;
    if (m && n) return Number(s) - Number(t);
    // numbers come before words
    return m === n ? (s < t ? -1 : 1) : m ? -1 : 1;
  }
  return p.length - q.length;
}

/** The oldest toolchain that `engines.lith` of a package allows. Our packages write ">=<version>"; anything else is no statement. */
export function neededToolchain(engines: unknown): string | undefined {
  const range = typeof engines === "object" && engines !== null ? (engines as { lith?: unknown }).lith : undefined;
  return typeof range === "string" && range.startsWith(">=") ? range.slice(2).trim() : undefined;
}

// Synchronous implementation of the macro interface's resolve(spec, from): injected by the host; the macro uses it only to recognize trigger modules imported by path
// (for example importing packages/lapis/src/index.ts directly is the same binding as importing `@lapisui/core`). Resolves by package.json exports (in the given condition order) and relative paths,
// undefined when not found. The native host uses the typelith condition (the frontend's package resolution), the Vite host import / default.
import * as sys from "#sys";
import * as path from "#sys/path";

const EXTENSIONS = ["", ".ts", ".tsx", ".d.ts", ".js", "/index.ts", "/index.tsx", "/index.js"];

function probe(base: string): string | undefined {
  const stripped = base.replace(/\.[cm]?js$/, "");
  const candidates = [base];
  for (const e of EXTENSIONS) candidates.push(stripped + e);
  for (const candidate of candidates) {
    try {
      if (sys.statSync(candidate)?.isFile() === true) return candidate;
    } catch {
      // next
    }
  }
  return undefined;
}

/** One target of exports: a string, an array (tried in order) or a condition object (in key order, the first key in conditions or default). */
function pick(target: unknown, conditions: readonly string[]): string | undefined {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const t of target as unknown[]) {
      const hit = pick(t, conditions);
      if (hit !== undefined && hit !== "") return hit;
    }
    return undefined;
  }
  if (typeof target === "object" && target !== null) {
    const record = target as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (key === "default" || conditions.includes(key)) {
        const hit = pick(record[key], conditions);
        if (hit !== undefined && hit !== "") return hit;
      }
    }
  }
  return undefined;
}

interface PackageJson {
  exports?: unknown;
  main?: unknown;
}

/** Target of sub ("." or "./x") in package.json exports / main */
function targetOf(pkg: PackageJson, sub: string, conditions: readonly string[]): string | undefined {
  const exp = pkg.exports;
  if (exp !== undefined && exp !== null) {
    // the sugar (a target, a list or conditions without "./" keys) is the "." entry
    const table = (typeof exp === "object" && !Array.isArray(exp) && Object.keys(exp).every((key) => key.startsWith(".")) ? exp : { ".": exp }) as Record<string, unknown>;
    if (table[sub] !== undefined) return pick(table[sub], conditions);
    // "./*" patterns: the longest prefix wins
    let best = "", rest = "";
    for (const key of Object.keys(table)) {
      const star = key.indexOf("*");
      if (star < 0 || star <= best.indexOf("*") || sub.length < key.length) continue;
      if (!sub.startsWith(key.slice(0, star)) || !sub.endsWith(key.slice(star + 1))) continue;
      best = key;
      rest = sub.slice(star, sub.length - (key.length - star - 1));
    }
    return best === "" ? undefined : pick(table[best], conditions)?.split("*").join(rest);
  }
  if (sub !== ".") return sub;
  return typeof pkg.main === "string" ? pkg.main : "index.js";
}

export type Resolver = (spec: string, from: string) => string | undefined;

interface FoundPackage {
  readonly pkgDir: string;
  readonly pkg: PackageJson;
}

/** conditions: exports conditions (order follows the keys in package.json; the first key in conditions or default wins). */
export function createResolver(conditions: readonly string[] = ["import"]): Resolver {
  const memo = new Map<string, string | undefined>();
  const pkgAtDir = new Map<string, FoundPackage | null>();
  const exportMemo = new Map<string, string | undefined>();

  const findPackage = (startDir: string, name: string): FoundPackage | null => {
    const visited: string[] = [];
    let found: FoundPackage | null = null;
    for (let dir = startDir; ; ) {
      const dirKey = name + "\0" + dir;
      if (pkgAtDir.has(dirKey)) {
        found = pkgAtDir.get(dirKey) ?? null;
        break;
      }
      visited.push(dirKey);
      const pkgDir = path.join(dir, "node_modules", name);
      const pkgFile = path.join(pkgDir, "package.json");
      if (sys.existsSync(pkgFile)) {
        const pkg = JSON.parse(sys.readFileSync(pkgFile, "utf8")) as PackageJson;
        found = { pkgDir, pkg };
        break;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    for (let i = 0; i < visited.length; i++) {
      pkgAtDir.set(visited[i]!, found);
    }
    return found;
  };

  const resolvePackageSub = (found: FoundPackage, sub: string): string | undefined => {
    const expKey = found.pkgDir + "\0" + sub;
    if (exportMemo.has(expKey)) return exportMemo.get(expKey);
    let resolved: string | undefined;
    const target = targetOf(found.pkg, sub, conditions);
    if (target !== undefined && target !== "") {
      // probe tries the extensions, so the target itself need not exist
      resolved = probe(path.resolve(found.pkgDir, target));
    }
    if (resolved !== undefined && resolved !== "") {
      resolved = sys.realpathSync(resolved);
    }
    exportMemo.set(expKey, resolved);
    return resolved;
  };

  return (spec: string, from: string): string | undefined => {
    const fromDir = path.dirname(from);
    const key = spec + "\0" + fromDir;
    if (memo.has(key)) return memo.get(key);
    let out: string | undefined;
    if (spec.startsWith(".") || spec.startsWith("/")) {
      out = probe(path.resolve(fromDir, spec));
      if (out !== undefined && out !== "") out = sys.realpathSync(out);
    } else {
      const parts = spec.split("/");
      const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
      const sub = "." + spec.slice(name.length);
      const found = findPackage(fromDir, name);
      if (found !== null) out = resolvePackageSub(found, sub);
    }
    memo.set(key, out);
    return out;
  };
}

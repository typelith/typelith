// Non-code package resources. Source modules always use the checker's resolved import.
// Every manifest and candidate probe goes through the caller's dependency reader.
import { posixDirname, posixJoin, posixRelative, posixResolve } from "./module-keys.ts";
import { sha256Utf8 } from "../../hir/shared/hash.ts";

export function assetUri(logical: string): string {
  return "asset://" + sha256Utf8(logical);
}

export interface ResourceText {
  readonly path: string;
  readonly text: string;
}

export interface ResourceReader {
  resolveText?(specifier: string, from: string): ResourceText | undefined;
}

function pick(target: unknown, conditions: readonly string[]): string | undefined {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const item of target) {
      const hit = pick(item, conditions);
      if (hit) return hit;
    }
  } else if (target && typeof target === "object") {
    for (const [key, value] of Object.entries(target)) {
      if (key === "default" || conditions.includes(key)) {
        const hit = pick(value, conditions);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

/** What `exports`, or `imports` for a `#name`, gives for `sub` under the conditions. */
export function exported(exports: unknown, sub: string, conditions: readonly string[]): string | undefined {
  if (!exports || typeof exports !== "object" || Array.isArray(exports)) return sub === "." ? pick(exports, conditions) : undefined;
  const map = exports as Record<string, unknown>;
  if (Object.hasOwn(map, sub)) return pick(map[sub], conditions);
  if (sub === ".") return pick(map, conditions);
  const patterns = Object.keys(map).filter(k => k.includes("*")).sort((a,b) => b.indexOf("*") - a.indexOf("*") || b.length - a.length);
  for (const pattern of patterns) {
    const at = pattern.indexOf("*"), tail = pattern.slice(at + 1);
    if (sub.startsWith(pattern.slice(0, at)) && sub.endsWith(tail)) {
      return pick(map[pattern], conditions)?.split("*").join(sub.slice(at, sub.length - tail.length));
    }
  }
  return undefined;
}

/** The directory a `file:` / `link:` dependency of the package in `from` names. */
export function localDependency(from: string, spec: unknown): string | undefined {
  return typeof spec === "string" && /^(?:file|link):/.test(spec) ? posixResolve(from, spec.slice(5)) : undefined;
}

/** A package.json that cannot be parsed (it may be half written) is read as absent. */
function manifest(text: string | undefined): unknown {
  try {
    return text === undefined ? undefined : JSON.parse(text) ?? undefined;
  } catch {
    return undefined;
  }
}

/** What the package.json of `dir` gives for the dependency `name` when that is a directory: as code finds it before it is installed. */
function declaredDirectory(text: string | undefined, dir: string, name: string): string | undefined {
  const pkg = manifest(text) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown>; peerDependencies?: Record<string, unknown> } | undefined;
  for (const field of [pkg?.dependencies, pkg?.devDependencies, pkg?.peerDependencies]) {
    const at = localDependency(dir, field?.[name]);
    if (at !== undefined) return at;
  }
  return undefined;
}

/** The entry of a package without `exports`, or of one that is not there. */
function mainOf(pkg: { types?: unknown; typings?: unknown; main?: unknown } | undefined): string {
  const file = [pkg?.types, pkg?.typings, pkg?.main].find(value => typeof value === "string" && value !== "") as string | undefined;
  return "./" + (file ?? "index").replace(/^\.\//, "");
}

export function packageResource(spec: string, base: string, read: (file: string) => string | undefined,
  probe: (file: string) => boolean, conditions: readonly string[] = ["typelith", "import"]): string | undefined {
  const parts = spec.split("/");
  const name = parts.slice(0, spec.startsWith("@") ? 2 : 1).join("/");
  const sub = "." + spec.slice(name.length);
  if (parts.includes("..") || parts.includes(".") || parts.includes("")) return undefined;
  for (let dir = base; ; dir = posixDirname(dir)) {
    const declared = declaredDirectory(read(posixJoin(dir, "package.json")), dir, name);
    let root = declared ?? posixJoin(dir, "node_modules", name);
    let text = read(posixJoin(root, "package.json"));
    if (text === undefined && declared !== undefined) { // a file: archive: only what is installed can be read
      root = posixJoin(dir, "node_modules", name);
      text = read(posixJoin(root, "package.json"));
    }
    const pkg = manifest(text) as { exports?: unknown; types?: unknown; typings?: unknown; main?: unknown } | undefined;
    const target = pkg?.exports === undefined ? (sub === "." ? mainOf(pkg) : sub) : exported(pkg.exports, sub, conditions);
    if (!target?.startsWith("./")) return undefined;
    const file = posixResolve(root, target);
    if (posixRelative(root, file).split("/").includes("..")) return undefined;
    if (probe(file)) return file;
    if (pkg?.exports === undefined && !target.split("/").at(-1)!.includes(".")) {
      for (const suffix of [".ts", ".tsx", ".js", "/index.ts", "/index.js"]) if (probe(file + suffix)) return file + suffix;
    }
    if (pkg !== undefined || posixDirname(dir) === dir) return undefined;
  }
}

export function resolveTextResource(spec: string, base: string, read: (file: string) => string | undefined,
  conditions?: readonly string[]): ResourceText | undefined {
  let result: ResourceText | undefined;
  packageResource(spec, base, read, path => {
    const text = read(path);
    if (text === undefined) return false;
    result = { path, text };
    return true;
  }, conditions);
  return result;
}

/** The `paths` entry for `spec`, an exact name before the longest matching wildcard prefix, and what its `*` stands for. */
function pathMapping(spec: string, options: Readonly<Record<string, unknown>>): { readonly targets: readonly string[]; readonly match: string } | undefined {
  const paths = options["paths"] as Record<string, string[]> | undefined;
  if (!paths) return undefined;
  if (Object.hasOwn(paths, spec)) return { targets: paths[spec]!, match: "" };
  let key: string | undefined, match = "", best = -1;
  for (const pattern of Object.keys(paths)) {
    const star = pattern.indexOf("*");
    if (star <= best || spec.length < pattern.length - 1) continue;
    const suffix = pattern.slice(star + 1);
    if (spec.startsWith(pattern.slice(0, star)) && spec.endsWith(suffix)) {
      key = pattern;
      best = star;
      match = spec.slice(star, spec.length - suffix.length);
    }
  }
  return key === undefined ? undefined : { targets: paths[key]!, match };
}

/** Whether the config may say what a package import is, instead of the node_modules directories. */
export function mappedByConfig(spec: string, options: Readonly<Record<string, unknown>>): boolean {
  return options["baseUrl"] !== undefined || pathMapping(spec, options) !== undefined;
}

// Non-code imports are absent from the checker's source graph. As for code, an
// exact path mapping wins over the longest matching wildcard prefix. Keep
// unsuccessful substitutions as dependencies of the selected file.
export function resolveAsset(spec: string, base: string, root: string, options: Readonly<Record<string, unknown>>,
  read: (file: string) => string | undefined, probe: (file: string) => boolean): string | undefined {
  if (spec.startsWith(".") || spec.startsWith("/")) {
    const path = posixResolve(base, spec);
    return probe(path) ? path : undefined;
  }
  const baseUrl = options["baseUrl"] as string | undefined;
  const pathBase = posixResolve(root, baseUrl ?? (options["pathsBasePath"] as string | undefined) ?? ".");
  const mapping = pathMapping(spec, options);
  if (mapping !== undefined) for (const target of mapping.targets) {
    const path = posixResolve(pathBase, target.replace("*", () => mapping.match));
    if (probe(path)) return path;
  }
  if (baseUrl !== undefined) {
    const file = posixResolve(pathBase, spec);
    if (probe(file)) return file;
  }
  return packageResource(spec, base, read, probe,
    [...(options["customConditions"] as string[] | undefined ?? []), "typelith", "import"]);
}

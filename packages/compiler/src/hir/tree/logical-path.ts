// @typelith/compiler/hir Pure-string POSIX logical path operations.
// Logical paths (@app/@pkg/@std virtual paths, DefKeys, ModuleKeys, macro inputs)
// must use POSIX semantics on every host; only real filesystem I/O may use platform paths.
// Zero host built-in dependencies, zero module-level mutable state.

function rootOf(p: string): string {
  if (p.startsWith("/")) return "/";
  return /^[A-Za-z]:\//.test(p) ? p.slice(0, 3) : "";
}

/** Normalize separators to `/`, resolve `.` / `..` and duplicate `/`, strip trailing `/`. */
export function posixNormalize(rawPath: string): string {
  // the checker normally supplies canonical absolute paths. Avoid splitting and rejoining
  // them for each import edge. The slow path also handles trailing separators.
  if (rawPath[0] === "/" && !rawPath.includes("\\") && !rawPath.includes("//") &&
      !rawPath.includes("/.") && !rawPath.endsWith("/")) return rawPath;
  const slashed = rawPath.split("\\").join("/");
  const root = rootOf(slashed);
  const stack: string[] = [];
  for (const seg of slashed.slice(root.length).split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg !== "..") stack.push(seg);
    else if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
    else if (root === "") stack.push("..");
  }
  return root !== "" ? root + stack.join("/") : stack.length === 0 ? "." : stack.join("/");
}

export function isPosixAbsolute(p: string): boolean {
  return rootOf(p.split("\\").join("/")) !== "";
}

export function posixJoin(...parts: readonly string[]): string {
  return posixNormalize(parts.filter((p) => p.length > 0).join("/"));
}

/** Resolve one or more segments against `base` (an absolute segment resets the base). */
export function posixResolve(base: string, ...parts: readonly string[]): string {
  let out = posixNormalize(base);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.length === 0) continue;
    out = isPosixAbsolute(p) ? posixNormalize(p) : posixJoin(out, p);
  }
  return out;
}

export function posixDirname(filePath: string): string {
  const norm = posixNormalize(filePath);
  const root = rootOf(norm);
  const idx = norm.lastIndexOf("/");
  return norm === root ? root : idx < 0 ? "." : idx < root.length ? root : norm.slice(0, idx);
}

export function posixBasename(filePath: string): string {
  const norm = posixNormalize(filePath);
  const root = rootOf(norm);
  if (norm === root) return "";
  const idx = norm.lastIndexOf("/");
  return idx < 0 ? norm : norm.slice(idx + 1);
}

export function posixExtname(filePath: string): string {
  const base = posixBasename(filePath);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "" : base.slice(dot);
}

/** Relative POSIX path from `fromDir` to `toPath` (`""` when equal, `toPath` across distinct roots). */
export function posixRelative(fromDir: string, toPath: string): string {
  const from = posixNormalize(fromDir);
  const to = posixNormalize(toPath);
  if (from === to) return "";
  const root = rootOf(from);
  if (root.toLowerCase() !== rootOf(to).toLowerCase()) return to;
  const a = from.slice(root.length).split("/").filter((s) => s.length > 0);
  const b = to.slice(root.length).split("/").filter((s) => s.length > 0);
  let common = 0;
  while (common < a.length && common < b.length && a[common] === b[common]) common++;
  return [...a.slice(common).map(() => ".."), ...b.slice(common)].join("/");
}

/** True when `file` is strictly inside directory `dir` (by path segment, not string prefix). */
export function isPathUnderDir(dir: string, file: string): boolean {
  const base = posixNormalize(dir);
  const path = posixNormalize(file);
  if (base[0] === "/") return path.length > base.length && path.startsWith(base === "/" ? base : base + "/");
  const rel = posixRelative(base, path);
  return rel.length > 0 && rel !== ".." && !rel.startsWith("../") && !isPosixAbsolute(rel);
}

/** A temporary sibling, so the final rename stays within the same filesystem. */
export class TempNames {
  private readonly pid: number;
  private seq = 0;

  constructor(pid: number) {
    this.pid = pid;
  }

  next(path: string): string {
    const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
    let suffix = "";
    for (let i = 0; i < 6; i++) suffix += chars.charAt(Math.floor(Math.random() * chars.length));
    return `${path}.tmp-${this.pid}-${(this.seq++).toString(36)}-${suffix}`;
  }
}

/** The errors which prove that the path names no entry. Others (permissions, handle limits, I/O) leave that unknown. */
function provesMissing(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  return error.code === "ENOENT" || error.code === "ENOTDIR" || error.code === "ENAMETOOLONG";
}

export function readIfExists<T>(read: (path: string) => T, path: string): T | undefined {
  try {
    return read(path);
  } catch (error) {
    if (provesMissing(error)) return undefined;
    throw error;
  }
}

export function parseStamp(text: string): Record<string, string | undefined> {
  const stamp: Record<string, string | undefined> = {};
  for (const line of text.split("\n")) {
    const m = /^(\w+) (.*)$/.exec(line);
    if (m) stamp[m[1]!] = m[2];
  }
  return stamp;
}

export function defaultCacheRoot(
  env: Readonly<Record<string, string | undefined>>,
  platform: string,
  resolve: (path: string) => string,
  join: (...parts: string[]) => string,
  checkoutDefault?: () => string,
): string {
  const given = env["LITH_CACHE_DIR"];
  if (given !== undefined && given !== "") return resolve(given);
  if (checkoutDefault !== undefined) return checkoutDefault();
  if (platform === "win32") {
    const localAppData = env["LOCALAPPDATA"];
    if (localAppData !== undefined && localAppData !== "") return join(localAppData, "lith", "cache");
    const profile = env["USERPROFILE"] ?? env["HOME"];
    if (profile === undefined || profile === "") throw new Error("no cache root: set LITH_CACHE_DIR or LOCALAPPDATA");
    return join(profile, ".cache", "lith");
  }
  const home = env["HOME"];
  if (platform !== "darwin") {
    const xdg = env["XDG_CACHE_HOME"];
    if (xdg !== undefined && xdg !== "") return join(xdg, "lith");
  }
  if (home === undefined || home === "") throw new Error("no cache root: set LITH_CACHE_DIR or HOME");
  return platform === "darwin" ? join(home, "Library", "Caches", "lith") : join(home, ".cache", "lith");
}

export function libLlvmNames(platform: string): readonly string[] {
  if (platform === "darwin") return ["libLLVM.dylib", "libLLVM.23.1.dylib"];
  if (platform === "win32") return ["LLVM-C.dll"];
  return ["libLLVM-23.so", "libLLVM.so.23.1", "libLLVM.so"];
}

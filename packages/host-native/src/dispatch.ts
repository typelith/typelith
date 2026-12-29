// Which version of `lith` runs a command. A project pins one with `"lith": { "toolchain" }` in its package.json; the running `lith`
// starts <data>/toolchains/<version>/bin/lith when that is another one. `lith toolchain use` puts a link to a version's `lith` in
// <data>/bin, or a copy where links cannot be made.

/** What the choice reads. Paths are joined with `/`. */
export interface DispatchHost {
  env(name: string): string | undefined;
  readonly homeDir: string | undefined;
  readonly cwd: string;
  /** The running executable, links resolved. */
  readonly exe: string;
  readonly exeSuffix: string;
  join(...parts: string[]): string;
  dirname(path: string): string;
  /** Links resolved; undefined when there is nothing there. */
  realpath(path: string): string | undefined;
  /** The text of a file, undefined when there is none. */
  read(path: string): string | undefined;
  /** The version of the toolchain at `prefix`, undefined when it says none. */
  versionOf(prefix: string): string | undefined;
}

/** The `lith` to run instead of this one: its toolchain directory, and the version unless the caller named the directory. */
export interface Dispatch {
  readonly exe: string;
  readonly home: string;
  readonly version: string;
}

function parsed(host: DispatchHost, path: string): { lith?: { toolchain?: unknown }; defaultToolchain?: unknown } | undefined {
  const text = host.read(path);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) ?? undefined;
  } catch (e) {
    throw new Error(`${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** The pin of the nearest package.json at or above `from` that has one. */
function projectPin(host: DispatchHost, from: string): unknown {
  for (let dir = from; ; dir = host.dirname(dir)) {
    const pin = parsed(host, host.join(dir, "package.json"))?.lith?.toolchain;
    if (pin !== undefined || dir === host.dirname(dir)) return pin;
  }
}

/** Undefined: this `lith` runs the command. Throws when the wanted version cannot be named or is not installed. */
export function chooseToolchain(host: DispatchHost, args: readonly string[]): Dispatch | undefined {
  const data = host.env("LITH_DATA_DIR") || (host.homeDir && host.join(host.homeDir, ".lith"));
  const own = host.dirname(host.dirname(host.exe));
  // A copy in <data>/bin has no toolchain of its own
  const copy = data !== undefined && data !== "" && host.realpath(data) === own;
  const home = host.env("LITH_HOME"), chosen = host.env("LITH_TOOLCHAIN");
  // LITH_HOME alone is the caller's own choice. With LITH_TOOLCHAIN another `lith` set both, and a project below may pin another.
  if (home && !chosen) return copy ? { exe: host.join(home, "bin", "lith" + host.exeSuffix), home, version: "" } : undefined;
  const end = args.indexOf("--"), options = end < 0 ? args : args.slice(0, end);
  // A project's own archive is not held to its pin
  let wanted = options.some(a => a === "--lib" || a.startsWith("--lib=")) ? undefined : projectPin(host, host.cwd);
  // Without a pin a `lith` started by another one stays with its version, and a copy takes the default
  if (home) wanted ??= chosen;
  else if (copy) {
    wanted ??= parsed(host, host.join(data, "config.json"))?.defaultToolchain;
    if (wanted === undefined) throw new Error("no default toolchain. Run lith toolchain prepare");
  }
  if (wanted === undefined) return undefined;
  if (typeof wanted !== "string" || !/^[a-zA-Z0-9][\w.+-]*$/.test(wanted)) throw new Error("invalid toolchain version " + JSON.stringify(wanted));
  if (!data) throw new Error("no directory for toolchains: set LITH_DATA_DIR");
  const root = host.join(data, "toolchains", wanted);
  const exe = host.join(root, "bin", "lith" + host.exeSuffix);
  const target = host.realpath(exe);
  if (target === host.exe || (!copy && host.versionOf(own) === wanted)) return undefined;
  if (target === undefined) {
    // This one can install it
    if (!copy && args[0] === "toolchain") return undefined;
    throw new Error(`${exe} does not exist. Run lith toolchain prepare`);
  }
  return { exe, home: root, version: wanted };
}

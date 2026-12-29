// @typelith/compiler/fe A project file a macro read while expanding one module (`MacroProject.readText` / `readAsset`).
// The module's HIR depends on what its own expansions read, so each read is recorded with the content the macro saw and
// stored with that module's L2 HIR entry (the dependency list of the entry, like a depfile): a lookup re-reads each file
// and misses when one changed. Modules without macro reads (every std module) carry an empty list.

import { isPosixAbsolute, posixNormalize, posixRelative, posixResolve } from "./spec/module-keys.ts";
import { sha256Bytes } from "../hir/shared/hash.ts";
import { compareLex } from "../hir/ids.ts";

export interface MacroInput {
  /** Canonical project-relative path, including @app/../ for sibling inputs. */
  readonly path: string;
  /** SHA-256 of the file's bytes, or "" when the file was absent. */
  readonly hash: string;
}

/** Reads a project file's bytes (`undefined`: there is no such file). */
export type MacroFileReader = (path: string) => Uint8Array | undefined;

/** The record of reading `path` as `bytes` (`undefined`: the file is absent). The one encoding of a macro input. */
export function macroInputOf(path: string, bytes: Uint8Array | undefined): MacroInput {
  return { path, hash: bytes === undefined ? "" : sha256Bytes(bytes) };
}

/** What macros see of the project's files during one batch: each file is read once, its absence included. */
export class MacroFileSnapshot {
  private readonly read: MacroFileReader;
  private readonly files = new Map<string, { readonly bytes: Uint8Array | undefined; readonly hash: string }>(); // detour-ok: the snapshot itself: one read per path for one batch
  private readonly taken = new Map<string, MacroInput>(); // detour-ok: the same snapshot, what a batch actually read

  constructor(read: MacroFileReader) {
    this.read = read;
  }

  /** The bytes of `physical`, recorded as a read of the logical path `path`. */
  bytes(path: string, physical: string): Uint8Array | undefined {
    let file = this.files.get(physical);
    if (file === undefined) {
      const bytes = this.read(physical);
      file = { bytes, hash: macroInputOf(path, bytes).hash };
      this.files.set(physical, file);
    }
    this.taken.set(path, { path, hash: file.hash });
    return file.bytes;
  }

  /** The reads since the last call, sorted by path. */
  takeInputs(): MacroInput[] {
    const inputs = [...this.taken.values()].sort((a, b) => compareLex(a.path, b.path));
    this.taken.clear();
    return inputs;
  }
}

/** Keep option paths rooted even when a macro calls path.resolve. Escape parent
 * components before handing them to the macro (a generated project may refer
 * to a sibling catalog). Only the file reader resolves them on the host. */
export function logicalMacroOptions(root: string, value: unknown): unknown {
  // Options also include arbitrary strings (locales, identifiers, etc.).
  if (typeof value === "string") {
    const slashed = value.split("\\").join("/");
    if (isPosixAbsolute(slashed) || slashed.startsWith("./") || slashed.split("/").includes("..") || slashed === ".") {
      const rel = posixRelative(root, posixResolve(root, slashed));
      return "/@app/" + rel.split("/").map(p => p === ".." ? "%2E%2E" : p.split("%").join("%25")).join("/");
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(item => logicalMacroOptions(root, item));
  if (typeof value !== "object" || value === null) return value;
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) result[k] = logicalMacroOptions(root, v);
  return result;
}

/** A macro package's options with the keys it declares as paths (`lith.macro.paths`) rooted; every other string is the macro's own. */
export function rootedOptions(root: string, options: unknown, paths: readonly string[]): unknown {
  if (typeof options !== "object" || options === null || Array.isArray(options)) return options;
  return Object.fromEntries(Object.entries(options).map(([key, value]) => [key, paths.includes(key) ? logicalMacroOptions(root, value) : value]));
}

/** Expansion, cache revalidation and the watcher resolve the same logical input. */
export function physicalMacroInput(root: string, path: string): string {
  if (!path.startsWith("@app/")) throw new Error("expected logical macro input");
  return posixResolve(root, path.slice(5));
}

export function macroInputPath(path: string): string {
  const slashed = path.split("\\").join("/");
  if (!isPosixAbsolute(slashed)) return "@app/" + posixNormalize(slashed);
  // Node's path.resolve("/@app", ...) on Windows prepends the current drive letter (e.g. "C:/@app/...").
  const rooted = /^[A-Za-z]:\/@app(?:\/|$)/.test(slashed) ? slashed.slice(2) : slashed;
  if (!rooted.startsWith("/@app/")) throw new Error("macro input outside @app");
  return "@app/" + posixNormalize(rooted.slice(6).split("/").map(p => p === "%2E%2E" ? ".." : p.split("%25").join("%")).join("/"));
}

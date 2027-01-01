// The macros of a build. Loading a macro program costs seconds, so it is made of the macro files that the modules of the program import,
// and a program without any loads nothing.

import { compareLex, makeModuleKey, splitModuleKey, type DefKey } from "../hir/ids.ts";
import { posixJoin } from "../fe/spec/module-keys.ts";
import type { MacroEnvironment, MacroSource } from "../fe/index.ts";
import type { MacroFile } from "../fe/session-types.ts";
import type { MacroExpander, MacroExpandTask } from "../fe/macro-worker.ts";
import type { MacroBatch } from "../fe/host.ts";
import type { CollectionEntry } from "../hir/tree/segment.ts";
import type { MacroInput } from "../fe/macro-input.ts";
import type { MacroPackage } from "./project/lith-config.ts";
import { hashParts } from "./cache/keys.ts";
import { macroOptionsJson } from "./workers/macro-worker-program.ts";
import type { PreparedMacros } from "./frontend.ts";
import type { WatchInputs } from "./watch/watch-paths.ts";

/** The macro files of the library, below its root, and their macros. A compiled macro program has all of them: so what a program uses of the
 * library makes no other macro program, and those that a toolchain brings serve every mix. */
export const LIBRARY_MACROS: Readonly<Record<string, readonly string[]>> = {
  "macros/ffi.ts": ["callbackSlot", "dlopen", "fromPointer"],
  "macros/quickjs.ts": ["evaluate", "set"],
  "macros/serde.ts": ["codec", "decode", "encode", "parse", "safeDecode", "stringify"],
};

/** `stdRoot` is its real path, by which the front end names files too. */
export function libraryMacroFiles(stdRoot: string): MacroFile[] {
  return Object.keys(LIBRARY_MACROS).map((path) => ({ moduleKey: makeModuleKey("std", path), file: posixJoin(stdRoot, path), exports: LIBRARY_MACROS[path]! }));
}

/** Loads the macro program of these packages. */
export type MacroBuild = (packages: readonly MacroPackage[], failedReads: WatchInputs[]) => Promise<PreparedMacros | undefined>;

/** What tells two macro programs of a session apart. */
const programName = (packages: readonly MacroPackage[]): string =>
  packages.map((p) => [p.name, ...p.exports].join("\0")).sort().join("\0\0");

export class ProjectMacros implements MacroSource, MacroExpander {
  private readonly build: MacroBuild;
  private readonly packageOfFile: (file: MacroFile) => MacroPackage;
  /** One program per set of packages: an edit that drops the last use of a macro and brings it back loads nothing. */
  private readonly loaded = new Map<string, PreparedMacros>();
  /** The program that expands in the current round. */
  private live: PreparedMacros | undefined;
  /** What a build that failed had read and looked for. */
  readonly failedReads: WatchInputs[] = [];
  /** Milliseconds spent loading macro programs. */
  spent = 0;

  private readonly now: () => number;
  private readonly always: readonly MacroFile[];

  /** `always`: the files that every macro program has, used or not. */
  constructor(packageOfFile: (file: MacroFile) => MacroPackage, build: MacroBuild, now: () => number, always: readonly MacroFile[] = []) {
    this.always = always;
    this.packageOfFile = packageOfFile;
    this.now = now;
    this.build = build;
  }

  /** Whether the program of the current round uses macros that are not of the standard library. Those must not read `project.inspect`: `lith check` takes the answer of an inspected session for them. */
  get ofPackages(): boolean { return this.live?.packages.some((p) => splitModuleKey(p.name).pkg !== "std") === true; }

  async environment(macroFiles: readonly MacroFile[]): Promise<MacroEnvironment> {
    this.failedReads.length = 0;
    const files = macroFiles.length === 0 ? [] : [...macroFiles.filter((f) => !this.always.some((a) => a.moduleKey === f.moduleKey)), ...this.always];
    const used = files.map(this.packageOfFile).sort((a, b) => compareLex(a.name, b.name));
    this.live = used.length === 0 ? undefined : await this.load(used);
    const live = this.live;
    if (live === undefined) return {};
    const options: Record<string, unknown> = {};
    for (const p of live.packages) if (p.options !== undefined) options[p.name] = p.options;
    return {
      macroImplHash: hashParts("lith:macro-configured", [live.macroImplHash, macroOptionsJson(options)]),
      macroRegistry: live.expander.registry,
    };
  }

  private async load(packages: readonly MacroPackage[]): Promise<PreparedMacros | undefined> {
    const key = programName(packages);
    let macros = this.loaded.get(key);
    if (macros !== undefined) return macros;
    const started = this.now();
    this.failedReads.length = 0;
    macros = await this.build(packages, this.failedReads);
    this.spent += this.now() - started;
    if (macros !== undefined) this.loaded.set(key, macros);
    return macros;
  }

  /** The files of the programs that are loaded or did not build. */
  sources(): readonly string[] {
    const files: string[] = [];
    for (const m of this.loaded.values()) files.push(...m.sources);
    for (const r of this.failedReads) files.push(...r.watchedFiles);
    return files;
  }

  current(): boolean { return this.live?.current() !== false; }

  /** A file that was saved after the last build of a macro program read it. Its directory may not have been watched then, so no event tells. */
  savedSince(digestOf: (file: string) => string | undefined): string | undefined {
    if (this.failedReads.length === 0) return this.current() ? undefined : this.live!.sources[0];
    for (const { watchedFiles, digests } of this.failedReads) for (const file of watchedFiles) {
      if (digests?.has(file) && digestOf(file) !== digests.get(file)) return file;
    }
    return undefined;
  }

  /** Builds the live program again; throws and keeps the old one if it does not build. */
  async reload(): Promise<void> {
    const old = [...this.loaded.values()];
    let next: PreparedMacros | undefined;
    if (this.live !== undefined) {
      this.failedReads.length = 0;
      next = await this.build(this.live.packages.map((p) => this.packageOfFile({ moduleKey: p.name, file: p.entry, exports: p.exports })), this.failedReads);
    }
    this.loaded.clear();
    this.live = next;
    if (next !== undefined) this.loaded.set(programName(next.packages), next);
    for (const m of old) await m.dispose();
  }

  async dispose(): Promise<void> {
    const old = [...this.loaded.values()];
    this.loaded.clear();
    this.live = undefined;
    for (const m of old) await m.dispose();
  }

  // The expander of the round's workers: what it forwards to changes with the program's imports.
  private get expander(): MacroExpander {
    if (this.live === undefined) throw new Error("[ICE] a macro was asked for in a program that can use none");
    return this.live.expander;
  }
  get registry(): ReadonlySet<DefKey> { return this.live?.expander.registry ?? new Set(); }
  get hasFinalizers(): boolean { return this.live?.expander.hasFinalizers === true; }
  readInput(path: string): MacroInput { return this.expander.readInput(path); }
  expand(batch: MacroBatch, tasks: readonly MacroExpandTask[], local?: boolean): ReturnType<MacroExpander["expand"]> {
    return this.expander.expand(batch, tasks, local);
  }
  finalize(batch: MacroBatch, collections: readonly CollectionEntry[]): ReturnType<MacroExpander["finalize"]> {
    return this.expander.finalize(batch, collections);
  }
  close(): Promise<void> { return this.dispose(); }
}

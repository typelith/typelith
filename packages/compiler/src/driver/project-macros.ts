// The macros of a build, built when the program first can use them. What a project depends on comes from the manifests and
// costs nothing; a macro program costs seconds to load, and a program without a module of a package that a macro's
// triggers are declared in has no site the macro could expand and nothing for its finalize to collect.

import type { DefKey, ModuleKey } from "../hir/ids.ts";
import { splitDefKey } from "../hir/ids.ts";
import type { MacroEnvironment, MacroSource } from "../fe/index.ts";
import type { MacroExpander, MacroExpandTask } from "../fe/macro-worker.ts";
import type { MacroBatch } from "../fe/host.ts";
import type { CollectionEntry } from "../hir/tree/segment.ts";
import type { MacroInput } from "../fe/macro-input.ts";
import type { MacroPackage } from "./project/lith-config.ts";
import { hashParts } from "./cache/keys.ts";
import { macroOptionsJson } from "./workers/macro-worker-program.ts";
import type { PreparedMacros } from "./frontend.ts";
import type { WatchInputs } from "./watch/watch-paths.ts";

/** The package of a module key (`name:path`), or "" for a key that names none. */
const packageOf = (key: ModuleKey): string => key.slice(0, Math.max(0, key.indexOf(":")));

/** The macro packages that a program of `modules` can use: those with a trigger declared in one of its packages. */
export function macrosUsedBy(packages: readonly MacroPackage[], modules: readonly ModuleKey[]): readonly MacroPackage[] {
  const present = new Set(modules.map(packageOf));
  return packages.filter((pkg) => pkg.triggers.some((trigger) => {
    const owner = packageOf(splitDefKey(trigger as DefKey).moduleKey);
    return owner === "" || present.has(owner);
  }));
}

/** Loads the macro program of the named packages. */
export type MacroBuild = (names: ReadonlySet<string>, failedReads: WatchInputs[]) => Promise<PreparedMacros | undefined>;

export class ProjectMacros implements MacroSource, MacroExpander {
  private declared: readonly MacroPackage[];
  private readonly discover: () => readonly MacroPackage[];
  private readonly build: MacroBuild;
  /** One program per set of packages: an edit that drops the last use of a macro and brings it back loads nothing. */
  private readonly loaded = new Map<string, PreparedMacros>();
  /** The program that expands in the current round. */
  private live: PreparedMacros | undefined;
  /** What a build that failed had read and looked for. */
  readonly failedReads: WatchInputs[] = [];
  /** Milliseconds spent loading macro programs. */
  spent = 0;

  private readonly now: () => number;

  constructor(discover: () => readonly MacroPackage[], build: MacroBuild, now: () => number) {
    this.now = now;
    this.discover = discover;
    this.build = build;
    this.declared = discover();
  }

  get any(): boolean { return this.declared.length > 0; }
  get triggers(): ReadonlySet<DefKey> { return new Set(this.declared.flatMap((p) => p.triggers as readonly DefKey[])); }

  async environment(modules: readonly ModuleKey[]): Promise<MacroEnvironment> {
    this.failedReads.length = 0;
    const used = macrosUsedBy(this.declared, modules);
    this.live = used.length === 0 ? undefined : await this.load(new Set(used.map((p) => p.name)));
    const live = this.live;
    if (live === undefined) return {};
    const decorators = [...new Set(live.packages.flatMap((p) => p.decorators))].sort();
    const options: Record<string, unknown> = {};
    for (const p of live.packages) {
      if (p.options === undefined) continue;
      options[p.name] = p.options;
      for (const t of p.triggers) options[t] = p.options;
    }
    const importTriggers = live.expander.importTriggers;
    return {
      macroImplHash: hashParts("lith:macro-configured", [live.macroImplHash, macroOptionsJson(options)]),
      macroRegistry: live.expander.registry,
      ...(decorators.length > 0 ? { macroDecorators: decorators } : {}),
      ...(importTriggers.size > 0 ? { macroImportTriggers: importTriggers } : {}),
      ...(Object.keys(options).length > 0 ? { macroOptions: options } : {}),
    };
  }

  private async load(names: ReadonlySet<string>): Promise<PreparedMacros | undefined> {
    const key = [...names].sort().join("\0");
    let macros = this.loaded.get(key);
    if (macros !== undefined) return macros;
    const started = this.now();
    this.failedReads.length = 0;
    macros = await this.build(names, this.failedReads);
    this.spent += this.now() - started;
    if (macros !== undefined) this.loaded.set(key, macros);
    return macros;
  }

  /** The manifests that say what there is, and the files of the programs that are loaded or did not build. */
  sources(): readonly string[] {
    const files: string[] = this.declared.map((p) => p.dir + "/package.json");
    for (const m of this.loaded.values()) files.push(...m.sources);
    for (const r of this.failedReads) files.push(...r.watchedFiles);
    return files;
  }

  current(): boolean { return this.live?.current() !== false; }

  /** Builds the live program again from the manifests as they are; throws and keeps the old one if it does not build. */
  async reload(): Promise<void> {
    const declared = this.discover();
    const old = [...this.loaded.values()];
    const names = this.live === undefined ? undefined : new Set(this.live.packages.map((p) => p.name));
    let next: PreparedMacros | undefined;
    if (names !== undefined) {
      this.failedReads.length = 0;
      next = await this.build(names, this.failedReads);
    }
    this.declared = declared;
    this.loaded.clear();
    this.live = next;
    if (next !== undefined) this.loaded.set(next.packages.map((p) => p.name).sort().join("\0"), next);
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
  get importTriggers(): ReadonlySet<DefKey> { return this.live?.expander.importTriggers ?? new Set(); }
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

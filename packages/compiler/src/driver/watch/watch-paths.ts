// Watch-loop decisions of `lith dev` / `lith watch` (driver/watch/loop.ts): which file events matter to the session's dependencies
//.

import type { ReadonlyFileSystem } from "../../fe/base.ts";
import { posixDirname, posixNormalize } from "../../fe/spec/module-keys.ts";
import { physicalMacroInput } from "../../fe/macro-input.ts";
import type { CliHost } from "../cli-host.ts";
import { projectDirOf } from "../project/lith-config.ts";

/** What makes a round run again: a front end DependencySnapshot, or the lists a dev session answers `lith check` with. */
export interface WatchInputs {
  readonly watchedFiles: Iterable<string>;
  readonly macroInputs?: Iterable<string>;
  readonly missingCandidates: Iterable<string>;
  readonly missingCandidateDirs: Iterable<string>;
  /** The SHA-256 of what was read of each file, where it was kept. */
  readonly digests?: ReadonlyMap<string, string | undefined> | undefined;
}

/** Compute the minimal set of directories covering all tracked FrontendSession input files. */
export function watchedDirsOf(trackedFiles: ReadonlySet<string>, fallbackFile: string): string[] {
  const dirs = new Set<string>();
  dirs.add(posixDirname(posixNormalize(fallbackFile)));
  for (const f of trackedFiles) dirs.add(posixDirname(posixNormalize(f)));
  return [...dirs].sort();
}

/**
 * The directories where a new file may be a source: the project `root` and those of the modules among `files`. A manifest, a configuration or a
 * file a macro looked for can lie in any directory above the project, which has nothing else to do with it.
 */
export function sourceDirsOf(files: ReadonlySet<string>, entry: string, root: string): string[] {
  return [posixNormalize(root), ...watchedDirsOf(new Set([...files].filter(file => /\.[cm]?tsx?$/.test(file))), entry)];
}

const SOURCE_FILE_EXT = /\.(?:[cm]?tsx?|json)$/;

/** A change that creates (or removes) a missing candidate or a directory on the way to one. */
export function isMissingCandidateChange(changePath: string, candidates: ReadonlySet<string>): boolean {
  const norm = posixNormalize(changePath);
  if (candidates.has(norm)) return true;
  // a directory on the way to a candidate, or the source a specifier without extension or with `.js` stands for (`./helper.ts`)
  for (const c of candidates) if (c.startsWith(`${norm}/`) || norm.startsWith(`${c.replace(/\.[cm]?jsx?$/, "")}.`)) return true;
  return false;
}

/**
 * What has appeared on the way to a missing candidate since a round looked for it: created before its directory was watched,
 * it has no event. `dirs`: the nearest directories that existed then.
 */
export function appearedCandidate(candidates: ReadonlySet<string>, dirs: ReadonlySet<string>, seen: ReadonlySet<string>,
  fs: ReadonlyFileSystem): string | undefined {
  for (const candidate of candidates) {
    for (let at = candidate, up = posixDirname(at); up !== at; at = up, up = posixDirname(at)) {
      if (!dirs.has(up)) continue;
      if (!seen.has(at) && (at === candidate ? fs.fileExists(at) : fs.directoryExists(at))) return at;
      if (at !== candidate) break;
      // Keep the source shorthand. Declarations are explicit candidates only for unresolved imports,
      // since a missing JS sibling already has a declaration.
      const stem = at.replace(/\.[cm]?jsx?$/, "");
      for (const path of [stem + ".ts", stem + ".tsx"]) if (!seen.has(path) && fs.fileExists(path)) return path;
      break;
    }
  }
  return undefined;
}

/** A change under one of the driver's own output directories (the build directory, the cache, `.lith`). */
export function isIgnoredWatchPath(changePath: string, ignoredDirs: readonly string[]): boolean {
  const norm = posixNormalize(changePath);
  return ignoredDirs.some((dir) => {
    const d = posixNormalize(dir);
    return d.length > 0 && (norm === d || norm.startsWith(`${d}/`));
  });
}

/**
 * One watch event against the session's dependencies. A directory watched only because a missing candidate's
 * nearest existing ancestor lies there (a macro's package probe can reach `~/work`) reports only that candidate's
 * creation; a directory of tracked files also reports those files and, as its own path, that it was replaced. New source
 * files count in `sourceDirs` (sourceDirsOf).
 * `root`: the project, whose own path says nothing about a file being a build output.
 */
export function isRelevantDependencyChange(changePath: string, tracked: ReadonlySet<string>, sourceDirs: ReadonlySet<string>,
  missingDirs: ReadonlySet<string>, missingFiles: ReadonlySet<string>, ignoredDirs: readonly string[], root = ""): boolean {
  if (isIgnoredWatchPath(changePath, ignoredDirs)) return false;
  const norm = posixNormalize(changePath);
  if (sourceDirs.has(norm) || [...tracked].some(file => posixDirname(file) === norm)) return true;
  const dir = posixDirname(norm);
  if (missingDirs.has(dir) && isMissingCandidateChange(changePath, missingFiles)) return true;
  if (!sourceDirs.has(dir) && !tracked.has(norm)) return false;
  return isRelevantWatchChange(changePath, tracked, ignoredDirs, root);
}

/** Filter a file watcher event against the FrontendSession's tracked inputs. */
export function isRelevantWatchChange(
  changePath: string,
  trackedFiles: ReadonlySet<string>,
  ignoredDirs: readonly string[],
  root = "",
): boolean {
  if (isIgnoredWatchPath(changePath, ignoredDirs)) return false;
  const norm = posixNormalize(changePath);
  if (norm.endsWith(".dSYM") || norm.includes(".dSYM/") || norm.endsWith(".o") || norm.endsWith(".ll")) return false;
  if (trackedFiles.has(norm)) return true;
  // Allow newly created source files inside a watched source directory (e.g. fixing a missing import),
  // but ignore build output folders like `out/`, `dist/`, `target/`, `node_modules/`.
  if (!SOURCE_FILE_EXT.test(norm)) return false;
  const segments = (root !== "" && norm.startsWith(`${root}/`) ? norm.slice(root.length) : norm).split("/");
  for (const seg of segments) {
    if (seg === "out" || seg === "dist" || seg === "target" || seg === "node_modules" || seg === ".git") return false;
  }
  return true;
}

/** What the rounds so far read and missed, and what has appeared since and had its round. */
interface WatchKnown {
  readonly files: Set<string>;
  readonly missing: Set<string>;
  readonly missingDirs: Set<string>;
  readonly appeared: Set<string>;
}

export function watchKnown(entry: string, appeared = new Set<string>()): WatchKnown {
  return { files: new Set([entry]), missing: new Set(), missingDirs: new Set(), appeared };
}

/** Waits for an edit of what the rounds so far read or missed: `check --watch`, `test --watch`, and `watch` while there is no program yet. */
export function editsOf(host: CliHost, entry: string, known: WatchKnown = watchKnown(entry),
  discovery?: { dirs: ReadonlySet<string>; matches(path: string): boolean }) {
  const changes = host.watchSupport!.changes(discovery ? [...discovery.dirs] : [posixDirname(entry)]);
  const iterator = changes[Symbol.asyncIterator]();
  const { files, missing, missingDirs, appeared } = known;
  return {
    close: (): void => changes.close(),
    /** False when there will be no more changes. `current`: whether the sources still are what the last round read. */
    async next(rounds: readonly WatchInputs[], current?: () => boolean): Promise<boolean> {
      const sought = new Set(rounds.flatMap(round => [...round.missingCandidates]));
      const soughtDirs = new Set(rounds.flatMap(round => [...round.missingCandidateDirs]));
      for (const round of rounds) for (const file of round.watchedFiles) files.add(file);
      for (const file of sought) missing.add(file);
      for (const dir of soughtDirs) missingDirs.add(dir);
      const root = projectDirOf(host.frontendFs, entry);
      for (const round of rounds) for (const path of round.macroInputs ?? []) files.add(physicalMacroInput(root, path));
      const dirs = new Set(watchedDirsOf(files, entry));
      const sourceDirs = new Set(sourceDirsOf(files, entry, root));
      if (discovery) for (const dir of discovery.dirs) dirs.add(dir);
      changes.update?.([...new Set([...dirs, ...missingDirs])]);
      // Saved before the directories were watched
      if (current?.() === false) {
        appeared.clear();
        return true;
      }
      // What an earlier round missed and this one found is no news
      const came = appearedCandidate(sought, soughtDirs, appeared, host.frontendFs);
      if (came !== undefined) {
        appeared.add(came); // what is there and still does not resolve is no reason for another round
        return true;
      }
      for (;;) {
        const step = await iterator.next();
        if (step.done) return false;
        if ([step.value, ...changes.drain?.() ?? []].some(c => {
          const path = posixNormalize(c.path);
          if (discovery && discovery.dirs.has(posixDirname(path)) && discovery.matches(path)) return true;
          return isRelevantDependencyChange(path, files, sourceDirs, missingDirs, missing, [], root);
        })) {
          appeared.clear(); // Only suppress repeats across immediate retries of the same edit.
          return true;
        }
      }
    },
  };
}

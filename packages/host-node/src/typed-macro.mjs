import { readFileSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// A macro package resolves and loads in-process the same way however the process started (
// a test runner, an embedding tool): `lith:` modules, the `lith-node` condition, the repo's `./x.js` specifiers for `./x.ts`,
// and erasable .ts under node_modules/ (Node's own type stripping refuses those) all come from the one loader hook.
import './ts-loader.mjs';
import { MACRO_COMPILER_SUBPATHS } from '../../compiler/src/driver/workers/macro-worker-program.ts';

const MACRO_SUBPATHS = new Map(MACRO_COMPILER_SUBPATHS);

const COMPILER = realpathSync(new URL('../../compiler/src/', import.meta.url)) + sep;
const required = createRequire(import.meta.url).cache;

// What this process runs, per file: the files it imports (recorded as each module is linked, so the module graph of a macro
// entry is a reachability query even when part of it was loaded for an earlier entry), the digest of the text it was made of,
// and how many times it has been loaded again. Node keeps a module for the life of the process under its URL, so a file whose
// text changed, and every file that imports it, get a new URL. The compiler's own sources stay: this process is that compiler.
const edges = new Map();
const digests = new Map();
const loads = new Map();

const digest = (file) => {
  try { return createHash('sha256').update(readFileSync(file)).digest('hex'); } catch { return 'absent'; }
};
const urlOf = (file) => {
  const n = loads.get(file);
  return pathToFileURL(file).href + (n === undefined ? '' : `?load=${n}`);
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Match the native MacroWorker project's binding to the host compiler.
    const host = MACRO_SUBPATHS.get(specifier);
    const result = nextResolve(host ? new URL('../../compiler/src/' + host, import.meta.url).href : specifier, context);
    const parent = context.parentURL;
    if (parent === undefined || !parent.startsWith('file:') || !result.url.startsWith('file:')) return result;
    const from = fileURLToPath(parent), file = fileURLToPath(result.url);
    let to = edges.get(from);
    if (to === undefined) edges.set(from, (to = new Set()));
    to.add(file);
    return loads.has(file) ? { ...result, url: urlOf(file) } : result;
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('file:')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    // the digest names the text that is loaded, also when the file is saved meanwhile
    for (;;) {
      const before = digest(file), result = nextLoad(url, context);
      if (digest(file) !== before) continue;
      digests.set(file, before);
      return result;
    }
  },
});

/** Every file the entry imports at run time, transitively (absolute paths, the entry included, sorted). */
function moduleGraph(entry) {
  const seen = new Set([entry]);
  const work = [entry];
  while (work.length > 0) {
    for (const next of edges.get(work.pop()) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        work.push(next);
      }
    }
  }
  return [...seen].sort();
}

/** Gives every loaded file that is not what is on disk, and the files that import one, a new URL. */
function renew() {
  const loaded = [...digests.keys()].filter((f) => !f.startsWith(COMPILER));
  const stale = new Set(loaded.filter((f) => digests.get(f) !== digest(f)));
  for (let size = -1; size !== stale.size;) {
    size = stale.size;
    for (const f of loaded) if ([...edges.get(f) ?? []].some((to) => stale.has(to))) stale.add(f);
  }
  for (const f of stale) {
    loads.set(f, (loads.get(f) ?? 0) + 1);
    edges.delete(f);
    digests.delete(f);
    delete required[f];
  }
}

/**
 * the Node host typed macro loader: imports the macro entry TS module in-process (same MacroMessage protocol). `sources` is
 * the macro program that was loaded: each file of its module graph with the digest of the text that runs.
 */
export async function loadNodeTypedMacro(entry) {
  const realEntry = realpathSync(entry);
  renew();
  let mod;
  try {
    mod = await import(urlOf(realEntry));
  } catch (e) {
    // Node keeps the failure under the same URLs, also when what was missing is there the next time
    for (const f of moduleGraph(realEntry)) if (digests.has(f) && !f.startsWith(COMPILER)) digests.set(f, 'failed');
    throw e;
  }
  if (typeof mod.macro !== 'function') {
    throw new Error(`${entry}: typed macro entry must export a function named "macro"`);
  }
  return {
    macro: mod.macro,
    finalize: typeof mod.finalize === 'function' ? mod.finalize : undefined,
    sources: new Map(moduleGraph(realEntry).map((f) => {
      if (!digests.has(f)) digests.set(f, digest(f)); // loaded with the compiler, before this module
      return [f, digests.get(f)];
    })),
  };
}

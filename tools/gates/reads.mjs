// What a suite reads, told by its own scripts: the modules they import and the files they name.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const STATIC = /^[ \t]*(?:import|export)\b(?!\s*type\b)(?:[^;'"]*?\bfrom)?\s*["'](\.[^"']+)["']/gm, DYNAMIC = /\bimport\s*\(\s*["'](\.[^"']+)["']/g;
/** `import { type A, type B }` is erased like `import type`. */
const erased = text => /^\s*import\s*\{([^}]*)\}\s*from/.exec(text)?.[1].split(",").map(name => name.trim()).filter(Boolean).every(name => name.startsWith("type ")) ?? false;
const isFile = path => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** The modules that `starts` load when they run, themselves included. What only their types come from is left out, and `apart` is not followed. */
export function modulesOf(root, starts, apart = new Set()) {
  const seen = new Set(starts);
  for (const file of seen) { // grows while it is walked
    if (!/\.[cm]?[jt]sx?$/.test(file) || !isFile(join(root, file))) continue;
    const text = readFileSync(join(root, file), "utf8");
    for (const [whole, path] of [...[...text.matchAll(STATIC)].filter(([line]) => !erased(line)), ...text.matchAll(DYNAMIC)]) {
      const target = relative(root, resolve(root, dirname(file), path)).split(sep).join("/");
      const found = [target, target.replace(/\.js$/, ".ts"), target.replace(/\.jsx?$/, ".tsx")].find(name => existsSync(join(root, name))) ?? target;
      if (!apart.has(found)) seen.add(found);
    }
  }
  return seen;
}

// lith is built, not loaded
const LITH = new Set(["tools/lib/native-lith.mjs"]);
let proofs, types;

/** What the proofs, their canaries and `lean/admission` read outside formal/: the modules of their scripts, and the files these and the Lean sources name. */
export function readByProofs(root) {
  if (proofs) return proofs;
  const own = execFileSync("git", ["-C", root, "ls-files", "-z", "formal"], { encoding: "utf8" }).split("\0").filter(file => file && isFile(join(root, file)));
  proofs = modulesOf(root, own.filter(file => file.endsWith(".mjs")), LITH);
  for (const file of own) for (const [name] of readFileSync(join(root, file), "utf8").matchAll(/\b(?:crates|packages|tools)\/[\w./-]+\w/g)) if (isFile(join(root, name))) proofs.add(name);
  return proofs;
}

/** The modules of `lean/types`: the front end, over the programs of the corpus. */
export const readByTypes = root => types ??= modulesOf(root, ["tools/corpus/check-corpus.mjs", "tools/corpus/fe-worker.mjs"], LITH);

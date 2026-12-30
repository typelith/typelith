// What the published npm packages use of a toolchain, as one hash. They are TypeScript that the toolchain compiles, with its own declarations
// of its library, its macro interface and the native modules, so these texts are the interface. A set of packages names the oldest toolchain
// with the interface it was made with (`engines.lith`); that bound rises when this hash changes and not before.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { appDeclarations, appModulesOf } from "../../packages/compiler/src/driver/project/app-modules.ts";
import { shardIndex } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { importSpecifiers } from "../lib/typescript.mjs";
import { npmSet } from "./npm-set.mjs";

/** The sources that a macro is compiled with: what these modules of the compiler consist of. */
function macroSources(root) {
  const compiler = join(root, "packages/compiler"), { exports } = JSON.parse(readFileSync(join(compiler, "package.json"), "utf8")), found = new Set();
  const visit = file => {
    if (found.has(file)) return;
    found.add(file);
    for (const { text } of importSpecifiers(file, readFileSync(file, "utf8"))) if (text.startsWith(".")) visit(resolve(dirname(file), text));
  };
  for (const name of ["./macro-sdk", "./logical-path"]) visit(join(compiler, exports[name]));
  return [...found].sort();
}

/** `prefix`: a toolchain for `target` that was made from the checkout `root`. */
export function npmInterface(root, prefix, target) {
  // the inspected runtime declares the same modules once more
  const dir = join(prefix, "lib/lith", target), { rows } = shardIndex(dir, target, readFileSync(join(dir, "manifest.json"), "utf8"), readFileSync(join(dir, "abi-manifest.json"), "utf8"), "plain"), names = new Set(npmSet(root).map(p => p.name)), hash = createHash("sha256");
  const add = (name, text) => hash.update(name).update("\0").update(text).update("\0");
  for (const module of appModulesOf(rows).filter(m => names.has(m.ownerPackage)).sort((a, b) => a.specifier < b.specifier ? -1 : 1)) add(module.specifier, appDeclarations(module));
  // The protocols that two halves speak without a declaration: each has a number
  add("abi", rows.filter(row => row.k === "abi").map(row => row.name + " " + row.v).sort().join("\n"));
  for (const file of ["lib.d.ts", "types.d.ts", "lith-modules.d.ts"].map(name => join(root, "packages/std", name)).concat(macroSources(root))) add(relative(root, file).replaceAll("\\", "/"), readFileSync(file));
  return hash.digest("hex");
}

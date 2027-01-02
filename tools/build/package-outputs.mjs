// The packages whose tests and applications read what they build (dist, generated declarations). git ignores all of it, so a
// checkout keeps the output of whatever was built there last. Each package's build ends here and records what it was built from;
// archive-check.mjs asks next to the archives.
//
//   node tools/build/package-outputs.mjs                    build them, in the order they need each other
//   node tools/build/package-outputs.mjs --twice            build them twice; fail if the second time changes a file
//   node tools/build/package-outputs.mjs --stamp <package>  the last step of that package's build
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomicSync } from "../../packages/host-node/src/atomic-file.mjs";
import { contentHash, sourceFiles } from "./native-stamp.mjs";

// What each is built from besides its own directory: the compiler transforms the sources of those after it.
const packages = { "bindgen-runtime": [], "lapis-compiler": [], lapis: ["bindgen-runtime", "lapis-compiler"], "lapis-primitives": ["bindgen-runtime", "lapis-compiler", "lapis"], "lapis-kit": ["bindgen-runtime", "lapis-compiler", "lapis"] };
export const outputStamp = (root, name) => join(root, "out/package-outputs", name + ".json");

/** What one of them is built from; `others`: see `sourceFiles`. The archives the declarations come from are checked on their own. */
const sourcesOf = (root, name, others) => sourceFiles(root, ["tools/lapis/gen-style-fields.mjs", "crates/lapis/style-fields.json"],
  [name, ...packages[name]].map(each => "packages/" + each), others);

/** The built files one of them has now. */
function outputsOf(root, name) {
  const dirs = [`packages/${name}/dist`, ...(name === "lapis" ? ["packages/lapis/types/generated", "packages/lapis/src/generated"] : [])];
  return dirs.filter(dir => existsSync(join(root, dir))).flatMap(dir => readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)));
}

/** Every path whose change can change what `outputsProblem` says. */
export const outputPaths = (root, others) => Object.keys(packages).flatMap(name =>
  [...sourcesOf(root, name, others).map(file => join(root, file)), outputStamp(root, name), ...outputsOf(root, name)]);

/** Every file of the packages that git ignores, with the hash of its content: the outputs and the generated sources. */
function ignoredFiles(root) {
  const r = spawnSync("git", ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...Object.keys(packages).map(name => "packages/" + name)],
    { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error("git ls-files: " + (r.stderr || r.error));
  return new Map(r.stdout.split("\0").filter(file => file && !file.split("/").includes("node_modules"))
    .map(file => [file, contentHash(root, [file])]));
}

const hashes = (root, name) => ({ sources: contentHash(root, sourcesOf(root, name)), outputs: contentHash("", outputsOf(root, name)) });

/** Why the outputs are not those of this checkout. Nothing built is no problem. */
export function outputsProblem(root) {
  for (const name of Object.keys(packages)) {
    if (!outputsOf(root, name).length) continue;
    if (!existsSync(outputStamp(root, name))) return `nothing says which sources packages/${name} was built from`;
    const have = JSON.parse(readFileSync(outputStamp(root, name), "utf8")), now = hashes(root, name);
    if (have.sources !== now.sources) return `packages/${name} was built from other sources`;
    if (have.outputs !== now.outputs) return `what packages/${name} built has changed since`;
  }
}

/** Whether every one of them is built, from the sources of this checkout. */
export const outputsBuilt = root => Object.keys(packages).every(name => outputsOf(root, name).length > 0) && outputsProblem(root) === undefined;

export function stampOutputs(root, name) {
  mkdirSync(dirname(outputStamp(root, name)), { recursive: true });
  writeFileAtomicSync(outputStamp(root, name), JSON.stringify(hashes(root, name)), 0o644);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, "../..");
  if (process.argv[2] === "--stamp") stampOutputs(root, process.argv[3]);
  else {
    // Their type checks read these, and a new checkout does not have them
    const { generate } = await import("../gen.mjs");
    await generate(["rt", "dts"]);
    const build = () => {
      for (const name of Object.keys(packages)) {
        const r = spawnSync(process.execPath, ["--run", "build"], { cwd: join(root, "packages", name), stdio: "inherit" });
        if (r.status !== 0) process.exit(r.status ?? 1);
      }
    };
    build();
    // A build that reads what one of its later steps writes gives other files the second time
    if (process.argv[2] === "--twice") {
      const first = ignoredFiles(root);
      build();
      const second = ignoredFiles(root);
      const changed = [...new Set([...first.keys(), ...second.keys()])].filter(file => first.get(file) !== second.get(file));
      if (changed.length) {
        console.error("The second build changed:\n  " + changed.sort().join("\n  "));
        process.exit(1);
      }
    }
  }
}

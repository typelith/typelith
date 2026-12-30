// The temporary projects whose pages the inspector tests and inspect-page.mjs drive.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const lith = resolve(import.meta.dirname, "../..");

/** A fresh project directory, ignored by git, from which the workspace packages resolve. */
export function probeDir(name) {
  const parent = join(lith, "packages/lapis/test");
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, "." + name + "-"));
}

/**
 * Puts `dir/tsconfig.json` on the paths of the examples. The pages also read renderer internals (@lapisui/core/native,
 * @lapisui/core/native-test, @lapisui/core/compositor), which are sealed from apps, so those are mapped as the probe maps them.
 */
export function probeProject(dir) {
  const config = file => JSON.parse(readFileSync(join(lith, file), "utf8"));
  const from = (base, paths) => Object.fromEntries(Object.entries(paths).map(([key, list]) =>
    [key, list.map(path => relative(dir, resolve(lith, base, path)))]));
  const probe = config("tests/lapis-probe/tsconfig.trace.json").compilerOptions.paths;
  const sealed = Object.fromEntries(["@lapisui/core/native", "@lapisui/core/native-test", "@lapisui/core/compositor"].map(key => [key, probe[key]]));
  const project = JSON.parse(readFileSync(join(dir, "tsconfig.json"), "utf8"));
  project.extends = relative(dir, join(lith, "examples/tsconfig.base.json"));
  project.compilerOptions = { ...project.compilerOptions,
    paths: { ...from("examples", config("examples/tsconfig.base.json").compilerOptions.paths), ...from("tests/lapis-probe", sealed) } };
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify(project, null, 2) + "\n");
}

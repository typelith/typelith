// The npm packages of this repository that are published: those of packages/ without `"private": true`. They are published together, as
// one set with one version.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** [{ name, dir, manifest }], what a package needs before the package itself; packages that need each other in the order of their names. */
export function npmSet(root) {
  const all = new Map(readdirSync(join(root, "packages")).sort().map(name => join(root, "packages", name)).filter(dir => existsSync(join(dir, "package.json")))
    .map(dir => { const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); return [manifest.name, { name: manifest.name, dir, manifest }]; }));
  const sorted = new Set();
  const visit = one => {
    if (sorted.has(one) || one.visiting) return;
    one.visiting = true;
    for (const [name, wanted] of Object.entries({ ...one.manifest.dependencies, ...one.manifest.peerDependencies, ...one.manifest.optionalDependencies })) {
      const other = all.get(name);
      if (!other || !wanted.startsWith("workspace:")) continue;
      if (other.manifest.private) throw Error(`${one.name} is published and needs ${name}, which is private`);
      visit(other);
    }
    sorted.add(one);
  };
  for (const one of all.values()) if (!one.manifest.private) visit(one);
  return [...sorted].map(({ name, dir, manifest }) => ({ name, dir, manifest }));
}

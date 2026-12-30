// What a change means where its paths do not say it: the files that are compared as data with those of the base commit.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const git = (root, ...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });

/** The workspace packages of `base`: directory under packages/ → its package.json. */
export function basePackages(root, base) {
  const files = git(root, "ls-tree", "-r", "-z", "--name-only", base, "--", "packages").split("\0").filter(file => /^packages\/[^/]+\/package\.json$/.test(file));
  return new Map(files.map(file => [file.split("/")[1], JSON.parse(git(root, "show", `${base}:${file}`))]));
}

/** The packages of `base` that named `dir` as a dependency. */
export function baseDependents(packages, dir) {
  const name = packages.get(dir).name;
  return [...packages].filter(([, meta]) => ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].some(kind => meta[kind]?.[name] !== undefined)).map(([other]) => other);
}

/** The maps of a pnpm lock file, one object for each of its YAML documents. A scalar, a list item or `{…}` stays the text it is. */
export function parseLock(text) {
  const documents = [];
  let open;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line === "---") continue;
    const indent = line.length - line.trimStart().length;
    const match = /^('(?:[^']|'')*'|"[^"]*"|.*?):(?: (.*))?$/.exec(line.slice(indent));
    const key = match ? match[1].replace(/^(['"])(.*)\1$/, "$2") : line.slice(indent);
    if (key === "lockfileVersion" && indent === 0) {
      documents.push({});
      open = [[-1, documents.at(-1)]];
    }
    while (open.at(-1)[0] >= indent) open.pop();
    const value = match ? match[2] ?? {} : "";
    open.at(-1)[1][key] = value;
    if (typeof value === "object") open.push([indent, value]);
  }
  return documents;
}

const DEPENDENCIES = ["dependencies", "devDependencies", "optionalDependencies"];

/** Everything that the lock file says an importer resolves to. A link to another package of the workspace is that package's. */
function resolved(lock, importer) {
  const seen = new Map([["", importer]]);
  const follow = (name, version) => {
    if (version.startsWith("link:")) return;
    const key = lock.snapshots?.[`${name}@${version}`] !== undefined ? `${name}@${version}` : version;
    if (seen.has(key)) return;
    const snapshot = lock.snapshots?.[key];
    if (snapshot === undefined) throw Error(`the lock file has no snapshot ${key}`);
    seen.set(key, [snapshot, lock.packages?.[key.replace(/\(.*$/, "")]]);
    for (const kind of DEPENDENCIES) for (const [next, at] of Object.entries(snapshot[kind] ?? {})) follow(next, at);
  };
  for (const kind of DEPENDENCIES) for (const [name, { version }] of Object.entries(importer[kind] ?? {})) follow(name, version);
  return seen;
}

/**
 * The importers of the workspace whose resolution differs between two lock files, or undefined when something outside the
 * importers differs (settings, overrides, the package manager itself).
 */
export function changedImporters(before, after) {
  const was = parseLock(before), is = parseLock(after);
  const rest = documents => documents.map(({ importers, packages, snapshots, ...other }, i) => (i === documents.length - 1 ? other : { importers, packages, snapshots, ...other }));
  if (!isDeepStrictEqual(rest(was), rest(is))) return undefined;
  const [a, b] = [was.at(-1), is.at(-1)];
  return [...new Set([...Object.keys(a.importers), ...Object.keys(b.importers)])].filter(name =>
    a.importers[name] === undefined || b.importers[name] === undefined || !isDeepStrictEqual(resolved(a, a.importers[name]), resolved(b, b.importers[name])));
}

/** `changedImporters` of the lock file of `base` and the one in the working tree. */
export function lockChanges(root, base, after) {
  return changedImporters(git(root, "show", `${base}:pnpm-lock.yaml`), after);
}

// run in a process of its own: two catalogues have the same module names
const DUMP = `
const exports = await import(process.argv[1]);
console.log(JSON.stringify({ ...exports }, (key, value) => value instanceof RegExp ? value.source : typeof value === "function" ? value.toString() : value));
`;
const catalogue = dir => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", DUMP, pathToFileURL(join(dir, "tools/gates/catalogue.mjs")).href], { encoding: "utf8" }));

/** The rows of the catalogue that are new or differ from those of `base`, or undefined when that cannot be told. */
export function changedSuites(root, base) {
  const dir = mkdtempSync(join(tmpdir(), "gates-base-"));
  try {
    mkdirSync(join(dir, "tree"));
    // the catalogue reads lists from the packages too
    git(root, "archive", `--output=${join(dir, "tools.tar")}`, base, "tools", "packages");
    execFileSync("tar", ["-xf", join(dir, "tools.tar"), "-C", join(dir, "tree")]);
    // the gates import from the dependencies of the root
    symlinkSync(join(root, "node_modules"), join(dir, "tree/node_modules"), "junction");
    let loaded;
    try {
      loaded = catalogue(join(dir, "tree"));
    } catch {
      return undefined; // it needs what only the tree of its own commit had
    }
    const { SUITES: before, ...was } = loaded;
    const { SUITES: after, ...is } = catalogue(root);
    if (!isDeepStrictEqual(was, is)) return undefined;
    const old = new Map(before.map(row => [row.id, row]));
    return after.filter(row => !isDeepStrictEqual(old.get(row.id), row));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

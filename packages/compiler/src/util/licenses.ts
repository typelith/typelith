// The licences of third-party code in a product: one text format, `==== <name> <version>` and the text below it,
// shared by LICENSES-*.txt files and the notices of npm packages. The driver and the Vite plugin share this.

export interface LicensedComponent {
  readonly name: string;
  readonly version: string;
  /** Empty: no text was found, and whoever builds is told. */
  readonly texts: readonly string[];
}

export interface LicenseFiles {
  exists(path: string): boolean;
  readText(path: string): string;
  /** The names in a directory. */
  list(dir: string): readonly string[];
}

/** A module of the program: its file, and whether it, or what it exports as `name`, is in the product. */
export interface LicensedModule {
  readonly file: string;
  uses(name: string | undefined): boolean;
}

const HEADER = /^==== (.+) (\S+)$/;
const FILE = /^(?:un)?(?:licen[cs]e|copying|copyright|notice|patents)(?:$|[.-])/i;
const NO_TEXT = /\.(?:[cm]?[jt]sx?|json|map)$/i;
/** Files that are usually somebody else's work and carry no notice a program shows: fonts and models. */
const RESOURCE = /\.(?:[ot]t[fc]|woff2?|eot|onnx|ort|gguf|tflite|safetensors|mlmodel|traineddata)$/i;

function clean(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, "");
}

function byName(a: LicensedComponent, b: LicensedComponent): number {
  const x = a.name.toLowerCase() + " " + a.version, y = b.name.toLowerCase() + " " + b.version;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** The notices as one text. Components with the same text share it: their headers follow each other. One with several texts has a header
 * over each. */
export function formatLicenses(components: Iterable<LicensedComponent>): string {
  const groups = new Map<string, { text: string; heads: Set<string> }>();
  for (const c of [...components].sort(byName)) for (const raw of c.texts) {
    // No line of a text may look like a header
    const text = clean(raw).replace(/^====(?= )/gm, " ====");
    if (text === "") continue;
    // The same words, however the lines are broken
    const key = text.replace(/\s+/g, " ");
    let group = groups.get(key);
    if (group === undefined) groups.set(key, group = { text, heads: new Set() });
    group.heads.add(`==== ${c.name} ${c.version}\n`);
  }
  return [...groups.values()].map(({ text, heads }) => [...heads].join("") + text + "\n").join("\n");
}

export function parseLicenses(text: string): LicensedComponent[] {
  const out = new Map<string, { name: string; version: string; texts: string[] }>();
  let heads: { name: string; version: string }[] = [];
  let lines: string[] = [];
  const end = (): void => {
    const body = clean(lines.join("\n"));
    for (const h of heads) {
      const key = h.name + " " + h.version;
      const have = out.get(key);
      if (have === undefined) out.set(key, { ...h, texts: body === "" ? [] : [body] });
      else have.texts.push(body);
    }
    heads = [];
    lines = [];
  };
  for (const line of text.split("\n")) {
    const m = HEADER.exec(line);
    if (m === null) { lines.push(line); continue; }
    if (lines.some(l => l !== "")) end();
    heads.push({ name: m[1]!, version: m[2]! });
  }
  end();
  return [...out.values()].sort(byName);
}

/** The components of which no text is known, as `name version`. */
export function unlicensed(components: Iterable<LicensedComponent>): string[] {
  return [...components].filter(c => c.texts.length === 0).sort(byName).map(c => c.name + " " + c.version);
}

function parent(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

interface PackageFile { readonly name?: string; readonly version?: string; readonly private?: boolean }
/** A row of a package's `lith-licenses.json`: what it has of others, and which modules, exports or bundled files bring it into a program. */
interface OwnNotice { readonly name: string; readonly version: string; readonly file: string; readonly uses: readonly string[] }

export interface PackageLicenses {
  readonly components: LicensedComponent[];
  /** The fonts and models in the product of which no package says whose they are. */
  readonly undeclared: readonly string[];
}

/**
 * The npm packages with modules or bundled files in the product; `modules` has both. Not those of the program itself (outside
 * node_modules) and not private ones, as Typelith's own are: they have no license to pass on. What such a package has of others
 * stands in its `lith-licenses.json`.
 */
export function packageLicenses(files: LicenseFiles, modules: Iterable<LicensedModule>): PackageLicenses {
  const roots = new Map<string, { dir: string; pkg: PackageFile } | undefined>();
  const rootOf = (dir: string): { dir: string; pkg: PackageFile } | undefined => {
    if (roots.has(dir)) return roots.get(dir);
    let found: { dir: string; pkg: PackageFile } | undefined;
    const file = dir + "/package.json";
    if (files.exists(file)) {
      const pkg = JSON.parse(files.readText(file)) as PackageFile;
      // A package.json without a name only says how its directory is loaded
      if (pkg.name !== undefined) found = { dir, pkg };
    }
    const up = parent(dir);
    if (found === undefined && up !== "" && up !== dir) found = rootOf(up);
    roots.set(dir, found);
    return found;
  };
  const packages = new Map<string, { pkg: PackageFile; modules: LicensedModule[] }>();
  const undeclared = new Set<string>();
  for (const m of modules) {
    if (RESOURCE.test(m.file) && m.uses(undefined)) undeclared.add(m.file);
    const root = rootOf(parent(m.file));
    if (root === undefined) continue;
    const have = packages.get(root.dir);
    if (have === undefined) packages.set(root.dir, { pkg: root.pkg, modules: [m] });
    else have.modules.push(m);
  }
  const out: LicensedComponent[] = [];
  for (const [dir, { pkg, modules: own }] of packages) {
    if (dir.includes("/node_modules/") && pkg.private !== true && own.some(m => m.uses(undefined))) {
      const names = [...files.list(dir)].filter(f => FILE.test(f) && !NO_TEXT.test(f)).sort();
      out.push({ name: pkg.name!, version: pkg.version ?? "0", texts: names.map(f => files.readText(dir + "/" + f)) });
      for (const m of own) undeclared.delete(m.file);
    }
    const list = dir + "/lith-licenses.json";
    if (!files.exists(list)) continue;
    for (const row of JSON.parse(files.readText(list)) as OwnNotice[]) {
      const by = row.uses.flatMap(use => {
        const at = use.indexOf("#");
        const path = dir + "/" + (at < 0 ? use : use.slice(0, at)), name = at < 0 ? undefined : use.slice(at + 1);
        return own.filter(m => (m.file === path || (path.endsWith("/") && m.file.startsWith(path))) && m.uses(name));
      });
      for (const m of by) undeclared.delete(m.file);
      if (by.length > 0) out.push({ name: row.name, version: row.version, texts: [files.readText(dir + "/" + row.file)] });
    }
  }
  return { components: out, undeclared: [...undeclared].sort() };
}

/** What to tell whoever builds about `components` and `undeclared`. */
export function licenseProblems(components: Iterable<LicensedComponent>, undeclared: readonly string[]): string[] {
  const missing = unlicensed(components);
  return [...missing.length > 0 ? ["no license text for " + missing.join(", ") + ": add it to what you distribute"] : [],
    ...undeclared.map(file => "no license is declared for the bundled file " + file + ": name it in lith-licenses.json beside the package.json of its package")];
}

/** A prefix's licenses.json. */
export interface Catalog {
  readonly version: number;
  readonly texts: readonly string[];
  readonly packages: readonly { readonly name: string; readonly version: string; readonly texts: readonly number[] }[];
  readonly sets: readonly (readonly number[])[];
  /** Per shard, the set of each member of its symbol index. */
  readonly shards: Readonly<Record<string, readonly number[]>>;
}

export function readCatalog(text: string): Catalog {
  const catalog = JSON.parse(text) as Catalog;
  if (catalog.version !== 1) throw new Error("licenses.json: unknown version " + catalog.version);
  return catalog;
}

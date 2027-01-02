// What docs/platforms/overview.md says of the capability packages, compared with what they do, and with the gaps listed on npm.
// A public package lists every missing implementation on Linux, macOS and Android in its README. It may also list a gap
// described only by the document. A facility absent from the platform does not count as a missing implementation.
//
// The `#host` map of a package, or another such map in its `imports`, names one file for each platform. A function that can only throw is a stub, and the code of its
// PlatformError says why: NOT_IMPLEMENTED (not written yet) or UNSUPPORTED_OS (the platform has no such facility). An entry with
// nothing but stubs is not there on that platform. One that throws NOT_IMPLEMENTED in some function or for some option, or whose
// function is a stub, is there in part. What else an implementation leaves out, only a person can tell: the table may say
// "partial" where this check sees nothing, but then its notes have to say what is missing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse, SyntaxKind } from "../lib/typescript.mjs";
import { parseLithConfig } from "../../packages/compiler/src/driver/project/lith-config.ts";
import { androidPermission } from "../../packages/compiler/src/driver/project/android.ts";

export const DOCUMENT = "docs/platforms/overview.md";
const MISSING = "NOT_IMPLEMENTED", ABSENT = "UNSUPPORTED_OS";
const PLATFORMS = {
  Android: ["lith-android", "lith"], Linux: ["lith-linux", "lith"], Windows: ["lith-windows", "lith"],
  macOS: ["lith-macos", "lith-darwin", "lith"], iOS: ["lith-ios", "lith-darwin", "lith"], Web: ["browser"],
};
const SYSTEMS = Object.values(PLATFORMS).flat().filter(key => key !== "lith" && key !== "browser");
/** Not the maps that only tell a compiled program from Node, or have a file of their own for types. */
const byPlatform = map => typeof map === "object" && (SYSTEMS.some(key => key in map) || "lith" in map && "browser" in map);
/** Where a public package must disclose missing implementations. */
const PUBLISHED_ON = ["Linux", "macOS", "Android"];
/** Where a missing implementation is announced. */
const PLANNED_ON = new Set(["iOS", "Windows"]);

const json = file => JSON.parse(readFileSync(file, "utf8"));
/** The target of a conditional map: the first key that holds, as Node and the compiler choose it. */
function choose(map, conditions) {
  if (map === undefined || typeof map === "string") return map;
  for (const [key, value] of Object.entries(map)) if (key === "default" || conditions.includes(key)) return choose(value, conditions);
}

function walk(node, visit) {
  if (visit(node) === false) return;
  node.forEachChild(child => walk(child, visit));
}
const FUNCTIONS = new Set([SyntaxKind.ArrowFunction, SyntaxKind.FunctionExpression, SyntaxKind.FunctionDeclaration]);
const bare = node => {
  while ([SyntaxKind.ParenthesizedExpression, SyntaxKind.AsExpression, SyntaxKind.SatisfiesExpression, SyntaxKind.AwaitExpression].includes(node?.kind)) node = node.expression;
  return node;
};

export class Hosts {
  #modules = new Map();
  #packages;
  constructor(root) {
    this.root = root;
    this.#packages = new Map(readdirSync(join(root, "packages")).map(name => join(root, "packages", name))
      .filter(dir => existsSync(join(dir, "package.json"))).map(dir => { const manifest = json(join(dir, "package.json")); return [manifest.name, { dir, manifest }]; }));
  }

  /** The packages whose entries import a map by platform: [{ name, dir, isPrivate, entries: Map<row of the table, { map, dir }> }]. */
  capabilities() {
    const found = [];
    for (const { dir, manifest } of this.#packages.values()) {
      const entries = new Map(), maps = new Map(Object.entries(manifest.imports ?? {}).filter(([, map]) => byPlatform(map)));
      if (!maps.size) continue;
      for (const [sub, target] of Object.entries(manifest.exports ?? {})) {
        if (typeof target !== "string") continue; // a part for one platform, or built code: no entry of a capability
        for (const specifier of this.#module(join(dir, target)).specifiers) {
          const map = maps.get(specifier);
          if (map) entries.set([manifest.name.split("/").at(-1), ...specifier.slice(1).split("/").filter(part => part !== "host")].join("/"), { map, dir, sub });
        }
      }
      if (entries.size) found.push({ name: manifest.name, manifest, dir, isPrivate: manifest.private === true, entries });
    }
    return found.sort((a, b) => a.name < b.name ? -1 : 1);
  }

  permissions({ map, dir }) {
    const names = new Set();
    walk(this.#module(join(dir, choose(map, PLATFORMS.Android))).tree, node => {
      if (node.kind === SyntaxKind.StringLiteral && node.text.startsWith("android.permission.")) names.add(node.text);
    });
    return names;
  }

  /** "yes", "partial", "no" or "none", and whether something of it is only not written yet. */
  status({ map, dir }, platform) {
    const target = choose(map, PLATFORMS[platform]);
    if (target === undefined) throw Error(`${dir}: nothing for ${platform}`);
    const file = join(dir, target), all = [...this.#exports(file).values()].filter(value => value !== "constant");
    if (all.length === 0) throw Error(`${file} has no function`);
    const stubs = all.filter(value => value instanceof Set), missing = stubs.some(codes => codes.has(MISSING));
    if (stubs.length === all.length) return { mark: missing ? "no" : "none", missing };
    const inside = this.#throwsMissing(file, new Set());
    return { mark: stubs.length || inside ? "partial" : "yes", missing: missing || inside };
  }

  #module(file) {
    let module = this.#modules.get(file);
    if (module) return module;
    const tree = parse(file, readFileSync(file, "utf8"));
    module = { file, tree, specifiers: [], imports: new Map(), locals: new Map(), exported: new Map(), stars: [], stubs: new Map() };
    this.#modules.set(file, module);
    for (const s of tree.statements) {
      const exported = s.modifiers?.some(m => m.kind === SyntaxKind.ExportKeyword);
      if (s.kind === SyntaxKind.ImportDeclaration) {
        const from = s.moduleSpecifier.text, clause = s.importClause;
        module.specifiers.push(from);
        for (const e of clause?.namedBindings?.elements ?? []) module.imports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text });
      } else if (s.kind === SyntaxKind.ExportDeclaration && !s.isTypeOnly) {
        const from = s.moduleSpecifier?.text;
        if (from) module.specifiers.push(from);
        if (!s.exportClause) module.stars.push(from);
        for (const e of s.exportClause?.elements ?? []) if (!e.isTypeOnly) module.exported.set(e.name.text, { from, name: (e.propertyName ?? e.name).text });
      } else if (s.kind === SyntaxKind.FunctionDeclaration && s.name) {
        module.locals.set(s.name.text, s);
        if (exported) module.exported.set(s.name.text, { name: s.name.text });
      } else if (s.kind === SyntaxKind.VariableStatement) {
        for (const d of s.declarationList.declarations) {
          if (d.name.kind !== SyntaxKind.Identifier) continue;
          module.locals.set(d.name.text, d.initializer);
          if (exported) module.exported.set(d.name.text, { name: d.name.text });
        }
      }
    }
    return module;
  }

  /** The file of an import inside the package or of another package of the workspace. */
  #resolve(file, specifier) {
    let target;
    if (specifier.startsWith(".")) target = join(dirname(file), specifier);
    else {
      const parts = specifier.split("/"), name = parts.splice(0, specifier.startsWith("@") ? 2 : 1).join("/"), found = this.#packages.get(name);
      const entry = found && choose(found.manifest.exports?.[["."].concat(parts).join("/")], ["typelith", "lith"]);
      target = entry && join(found.dir, entry);
    }
    if (target === undefined) return undefined;
    return [target, target.replace(/\.js$/, ".ts")].find(existsSync);
  }

  #exports(file) {
    if (file === undefined) return new Map(); // a module of the standard library or of another registry
    const module = this.#module(file), out = new Map();
    for (const from of module.stars) for (const [name, value] of this.#exports(this.#resolve(file, from))) out.set(name, value);
    for (const [name, { from, name: original }] of module.exported) out.set(name, from ? this.#exports(this.#resolve(file, from)).get(original) : this.#value(module, original));
    return out;
  }

  /** What a name is: the codes of a function or object of functions that can only throw, "constant" for one that only answers a literal, or undefined. */
  #value(module, name) {
    if (module.stubs.has(name)) return module.stubs.get(name);
    module.stubs.set(name, undefined); // a function that calls itself
    let value;
    const local = bare(module.locals.get(name)), imported = module.imports.get(name);
    if (local) value = this.#expr(module, local);
    else if (imported) value = this.#exports(this.#resolve(module.file, imported.from)).get(imported.name);
    module.stubs.set(name, value);
    return value;
  }

  #expr(module, node) {
    if (node.kind === SyntaxKind.Identifier) return this.#value(module, node.text);
    if (FUNCTIONS.has(node.kind)) return this.#function(module, node);
    if (node.kind === SyntaxKind.ObjectLiteralExpression && node.properties.length > 0) {
      const codes = new Set();
      for (const prop of node.properties) {
        let member;
        if (prop.kind === SyntaxKind.ShorthandPropertyAssignment) member = this.#value(module, prop.name.text);
        else if (prop.kind === SyntaxKind.PropertyAssignment) member = this.#expr(module, bare(prop.initializer));
        else if (prop.kind === SyntaxKind.MethodDeclaration) member = this.#function(module, prop);
        if (!(member instanceof Set)) return undefined;
        for (const code of member) codes.add(code);
      }
      return codes;
    }
    return undefined;
  }

  #function(module, fn) {
    if (!fn.body || fn.asteriskToken) return undefined;
    if (fn.body.kind !== SyntaxKind.Block) {
      const body = bare(fn.body);
      return [SyntaxKind.FalseKeyword, SyntaxKind.TrueKeyword, SyntaxKind.NullKeyword, SyntaxKind.StringLiteral].includes(body.kind) ? "constant" : this.#thrown(module, body);
    }
    const codes = new Set();
    let answers = false;
    const add = more => { if (more instanceof Set) for (const code of more) codes.add(code); return more instanceof Set; };
    walk(fn.body, node => {
      if (FUNCTIONS.has(node.kind)) return false;
      if (node.kind === SyntaxKind.ReturnStatement && !(node.expression && add(this.#thrown(module, bare(node.expression))))) answers = true;
      if (node.kind === SyntaxKind.ThrowStatement) add(this.#code(node.expression));
    });
    const last = fn.body.statements.at(-1);
    const ends = last?.kind === SyntaxKind.ThrowStatement || last?.kind === SyntaxKind.ReturnStatement
      || last?.kind === SyntaxKind.ExpressionStatement && add(this.#thrown(module, bare(last.expression)));
    return !answers && ends && codes.size ? codes : undefined;
  }

  /** The codes of a call that does not come back, or of a feed whose start only throws. */
  #thrown(module, node) {
    if (node.kind !== SyntaxKind.CallExpression || node.expression.kind !== SyntaxKind.Identifier) return undefined;
    const value = this.#value(module, node.expression.text);
    if (value instanceof Set) return value;
    const imported = module.imports.get(node.expression.text);
    if (imported && node.arguments.length >= 1 && (imported.name === "latest" || imported.name === "queued")
      && this.#resolve(module.file, imported.from) === join(this.root, "packages/lapis-capability-types/src/feed.ts")) {
      const start = bare(node.arguments[0]);
      if (start.kind === SyntaxKind.Identifier) {
        const startValue = this.#value(module, start.text);
        return startValue instanceof Set ? startValue : undefined;
      }
      if (FUNCTIONS.has(start.kind)) return this.#function(module, start);
    }
    return undefined;
  }

  #code(node) {
    const argument = node.kind === SyntaxKind.NewExpression ? node.arguments?.[0] : undefined;
    return argument?.kind === SyntaxKind.StringLiteral && (argument.text === MISSING || argument.text === ABSENT) ? new Set([argument.text]) : undefined;
  }

  /** Whether the file, or one of its package that it takes something other than stubs from, throws NOT_IMPLEMENTED. */
  #throwsMissing(file, seen) {
    if (seen.has(file)) return false;
    seen.add(file);
    const module = this.#module(file);
    let found = false;
    walk(module.tree, node => { if (node.kind === SyntaxKind.NewExpression && this.#code(node)?.has(MISSING)) found = true; });
    return found || module.specifiers.some(from => {
      const next = from.startsWith(".") && !/\.d\.ts$/.test(from) ? this.#resolve(file, from) : undefined;
      if (!next) return false;
      const values = [...this.#exports(next).values()];
      return !(values.length && values.every(value => value instanceof Set)) && this.#throwsMissing(next, seen);
    });
  }
}

/** The rows of the Markdown table whose first heading is `heading`, as objects by heading. */
function table(text, heading, readme = false) {
  const lines = text.split("\n"), cells = line => line.split("|").slice(1, -1).map(cell => cell.trim());
  const starts = line => line.startsWith("|") && cells(line)[0] === heading;
  const at = lines.findIndex(starts);
  if (at < 0 && readme) return undefined;
  if (at < 0) throw Error(`${DOCUMENT} has no table "${heading}"`);
  const head = cells(lines[at]), rows = [];
  if (readme) {
    const separator = cells(lines[at + 1] ?? "");
    if (head.join("|") !== "Entry|Platform|Missing" || separator.length !== 3 || !separator.every(cell => /^:?-+:?$/.test(cell))
      || lines.slice(at + 1).some(starts)) return [];
  }
  for (let i = at + 2; lines[i]?.startsWith("|"); i++) rows.push(Object.fromEntries(cells(lines[i]).map((cell, n) => [head[n], cell])));
  return rows;
}

function checkReadme(name, dir, gaps, problems) {
  const file = join(dir, "README.md"), source = name + "/README.md";
  const rows = existsSync(file) ? table(readFileSync(file, "utf8"), "Entry", true) : undefined;
  if (rows?.length === 0) problems.push(`${source}: expected one nonempty table with columns Entry | Platform | Missing`);
  for (const row of rows ?? []) {
    if (!row.Entry || !row.Platform || !row.Missing || Object.keys(row).length !== 3) {
      problems.push(`${source}: each row needs an entry, a platform and what is missing`);
      continue;
    }
    for (const platform of row.Platform.split(", ")) {
      const gap = `${row.Entry} on ${platform}`;
      if (!gaps.delete(gap)) problems.push(`${source}: unexpected gap for ${gap}`);
    }
  }
  for (const [gap, required] of gaps) if (required) problems.push(`${source}: list what is missing for ${gap}`);
}

export function checkCapabilityPlatforms(root, text = readFileSync(join(root, DOCUMENT), "utf8"), hosts = new Hosts(root)) {
  const problems = [], rows = new Map(table(text, "Package").map(row => [row.Package, row]));
  const notes = new Set(table(text, "Entry").flatMap(row => row.Platform.split(", ").map(platform => row.Entry + " " + platform)));
  for (const { name, manifest, dir, isPrivate, entries } of hosts.capabilities()) {
    const gaps = new Map();
    if (!isPrivate) {
      const file = name + "/package.json";
      try {
        const android = parseLithConfig(file, manifest)?.android;
        for (const entry of android?.keys() ?? []) {
          const names = new Set();
          // Read the original list too. The driver takes a union, which hides repetitions.
          for (const permission of manifest.lith.android[entry].permissions ?? []) {
            const key = androidPermission(permission)[1];
            if (names.has(key)) problems.push(`${file} ${entry}: duplicate permission ${key}`);
            names.add(key);
          }
        }
        for (const host of entries.values()) {
          const granted = android?.get(host.sub)?.permissions ?? [];
          for (const key of hosts.permissions(host)) {
            if (!granted.some(p => androidPermission(p)[1] === key)) problems.push(`${file} ${host.sub}: missing permission ${key}`);
          }
        }
      } catch (error) { problems.push(error.message); }
    }
    for (const [entry, host] of entries) {
      const row = rows.get(entry);
      if (!row) problems.push(`${DOCUMENT} has no row for ${entry} (${name})`);
      rows.delete(entry);
      for (const platform of Object.keys(PLATFORMS)) {
        const { mark, missing } = hosts.status(host, platform), says = row?.[platform];
        const word = mark === "no" && PLANNED_ON.has(platform) ? "planned" : mark;
        if (row && says !== word && !(says === "partial" && mark === "yes")) problems.push(`${DOCUMENT}: ${entry} on ${platform} is "${word}", and the table says "${says}"`);
        if (says === "partial" && !notes.delete(`${entry} ${platform}`)) problems.push(`${DOCUMENT}: nothing says what ${entry} leaves out on ${platform}`);
        if (PUBLISHED_ON.includes(platform) && (missing || mark === "yes" && says === "partial")) gaps.set(`${entry} on ${platform}`, missing);
      }
    }
    if (!isPrivate) checkReadme(name, dir, gaps, problems);
  }
  for (const entry of rows.keys()) problems.push(`${DOCUMENT}: no package has the entry ${entry}`);
  for (const note of notes) problems.push(`${DOCUMENT}: a note on ${note}, which the table does not call partial`);
  return problems;
}

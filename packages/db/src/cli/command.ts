// `lith db …`: the command of @typelith/db, declared as `"lith": { "commands": { "db" } }` and run by the driver as a
// lith program on every host. Generation is explicit: `lith db gen` before `lith build`.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "lith:fs";
import { parseArgs } from "lith:cli";
import { join } from "../platform/paths.js";
import { isRecord, readDbConfig, type DbConfig } from "../generator/config.js";
import { MIGRATION_FILE } from "../generator/files.js";
import { generate, readProject } from "../generator/index.js";
import { DbGenError, Diagnostics, formatDiagnostics, relPath, type Diagnostic } from "../generator/source.js";

/** What the driver hands a command (driver/project/plugin-command.ts). */
export interface CommandContext {
  /** The project directory (its package.json has "lith.db"). */
  readonly root: string;
  readonly cwd: string;
  /** The project's package.json (path). */
  readonly packageJson: string;
  readonly log: { warn(message: string): void };
}

const USAGE = `usage: lith db <command> [options]

  gen [--db <name>]                    generate .lith/gen/db/<name>.ts for every database in package.json "lith.db"
  check [--db <name>]                  fail when a generated file is missing or out of date (CI), or the project's
                                       "imports" lack "#db/*"
  migration new <name> [--db <name>]   create the next migration file (<version>_<name>.sql)

--db is needed only when the project configures more than one database (migration new).
`;

const IMPORTS_KEY = "#db/*";
const IMPORTS_TARGET = "./.lith/gen/db/*.ts";
const MIGRATION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** Text that ends with a newline, written line-wise (console.log / console.error add the final newline). */
function writeOut(text: string): void {
  console.log(text.endsWith("\n") ? text.slice(0, -1) : text);
}

function writeErr(text: string): void {
  console.error(text.endsWith("\n") ? text.slice(0, -1) : text);
}

interface Args {
  readonly db: string | null;
  readonly positionals: string[];
}

/** `--db <name>` / `--db=<name>` and positionals (lith:cli parseArgs, strict). */
function parse(args: readonly string[]): Args {
  let parsed;
  try {
    parsed = parseArgs({ args, options: { db: { type: "string" } }, allowPositionals: true });
  } catch (e) {
    throw new UsageError(`lith db: ${e instanceof Error ? e.message : String(e)}`);
  }
  const db = parsed.values["db"];
  if (db === "") throw new UsageError("lith db: --db needs a value");
  return { db: typeof db === "string" ? db : null, positionals: parsed.positionals };
}

/** The project's databases (throws a DbGenError on a bad configuration). */
function configs(root: string): DbConfig[] {
  const project = readProject(root);
  const diags = new Diagnostics();
  const list = readDbConfig(root, project.packageJson, project.packageJsonSrc, diags);
  if (diags.errorCount() > 0) throw new DbGenError(diags.list);
  return list;
}

/** The one database a command acts on: `--db`, or the only one configured. */
function pickDb(root: string, name: string | null): DbConfig {
  const list = configs(root);
  const names = list.map((c) => c.name).join(", ");
  const only = list[0];
  if (only === undefined) throw new UsageError(`lith db: the project configures no database ("lith": { "db": [ … ] } in package.json)`);
  if (name !== null) {
    const hit = list.find((c) => c.name === name);
    if (hit === undefined) throw new UsageError(`lith db: no database named "${name}" (have: ${names})`);
    return hit;
  }
  if (list.length > 1) throw new UsageError(`lith db: the project has several databases (${names}); choose one with --db <name>`);
  return only;
}

function printDiagnostics(diagnostics: readonly Diagnostic[]): void {
  if (diagnostics.length > 0) writeErr(formatDiagnostics(diagnostics) + "\n");
}

function gen(args: readonly string[], ctx: CommandContext): number {
  const o = parse(args);
  const extra = o.positionals[0];
  if (extra !== undefined) throw new UsageError(`lith db gen: unexpected argument ${extra}`);
  const r = generate(ctx.root, o.db === null ? null : [o.db], "write");
  printDiagnostics(r.diagnostics);
  for (const out of r.outputs) {
    if (out.content === null) continue;
    writeOut(`${out.changed ? "generated" : "up to date"} ${out.rel}\n`);
  }
  for (const f of r.removed) writeOut(`removed ${f} (no longer in "lith.db")\n`);
  if (!r.ok) return 1;
  if (r.outputs.length === 0) ctx.log.warn(`the project configures no database ("lith": { "db": [ … ] } in package.json)`);
  return 0;
}

/** The project's `"imports"["#db/*"]`. */
function importsTarget(packageJson: string): unknown {
  const json: unknown = JSON.parse(readFileSync(packageJson, "utf8"));
  if (!isRecord(json)) return undefined;
  const imports = json["imports"];
  return isRecord(imports) ? imports[IMPORTS_KEY] : undefined;
}

function check(args: readonly string[], ctx: CommandContext): number {
  const o = parse(args);
  const extra = o.positionals[0];
  if (extra !== undefined) throw new UsageError(`lith db check: unexpected argument ${extra}`);
  const r = generate(ctx.root, o.db === null ? null : [o.db], "check");
  printDiagnostics(r.diagnostics);
  let failed = !r.ok;
  for (const out of r.outputs) {
    if (out.content === null) continue;
    if (out.stale) {
      writeOut(`out of date: ${out.rel} (run lith db gen)\n`);
      failed = true;
    } else writeOut(`ok ${out.rel}\n`);
  }
  for (const f of r.removed) {
    writeOut(`stale: ${f} is not generated from any database in "lith.db" (run lith db gen to remove it)\n`);
    failed = true;
  }
  if (r.outputs.length > 0) {
    const target = importsTarget(ctx.packageJson);
    if (target !== IMPORTS_TARGET) {
      const found = target === undefined ? "null" : JSON.stringify(target);
      writeOut(`package.json: "imports" must map ${JSON.stringify(IMPORTS_KEY)} to ${JSON.stringify(IMPORTS_TARGET)} so that #db/<name> resolves to the generated files (found ${found})\n`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

function migrationNew(args: readonly string[], ctx: CommandContext): number {
  const o = parse(args);
  const name = o.positionals[0];
  if (o.positionals.length !== 1 || name === undefined) throw new UsageError("usage: lith db migration new <name> [--db <name>]");
  if (!MIGRATION_NAME.test(name)) throw new UsageError(`lith db migration new: the name may contain letters, digits, "_" and "-" (got ${JSON.stringify(name)})`);
  const cfg = pickDb(ctx.root, o.db);
  mkdirSync(cfg.migrations, { recursive: true });
  let max = 0;
  let width = 4;
  for (const f of readdirSync(cfg.migrations)) {
    const m = MIGRATION_FILE.exec(f);
    if (m === null) continue;
    const digits = m[1] ?? "";
    max = Math.max(max, Number(digits));
    width = Math.max(width, digits.length);
  }
  const version = String(max + 1).padStart(width, "0");
  if (version.length > width) {
    ctx.log.warn(`version ${version} has more digits than the existing migration files; rename them to ${version.length} digits so they list in order`);
  }
  const file = join(cfg.migrations, `${version}_${name}.sql`);
  if (existsSync(file)) throw new Error(`EEXIST: file already exists, open '${file}'`);
  writeFileSync(file, `-- ${name}\n`);
  writeOut(`created ${relPath(ctx.root, file)}\n`);
  return 0;
}

function dispatch(args: readonly string[], ctx: CommandContext): number {
  const sub: string | undefined = args[0];
  const rest = args.slice(1);
  switch (sub) {
    case "gen":
      return gen(rest, ctx);
    case "check":
      return check(rest, ctx);
    case "migration":
      if (rest[0] !== "new") throw new UsageError("usage: lith db migration new <name> [--db <name>]");
      return migrationNew(rest.slice(1), ctx);
    case "help":
    case "--help":
    case "-h":
      writeOut(USAGE);
      return 0;
    case undefined:
      writeErr(USAGE);
      return 2;
    default:
      throw new UsageError(`lith db: unknown command "${sub}"\n\n${USAGE}`);
  }
}

/** The command contract of the driver: `run(args, ctx)` returns the exit code. */
export function run(args: string[], ctx: CommandContext): number {
  try {
    return dispatch(args, ctx);
  } catch (e) {
    if (e instanceof UsageError) {
      writeErr(e.message.endsWith("\n") ? e.message : e.message + "\n");
      return 2;
    }
    if (e instanceof DbGenError) {
      writeErr(formatDiagnostics(e.diagnostics) + "\n");
      return 1;
    }
    throw e;
  }
}

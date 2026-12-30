// Temporary project of a single-entry program: `lith build/run/check <entry.ts>` and the corpus runner generate the same project for one entry file.
// This is the only place that writes it and the project description in the session options fingerprint. Equal descriptions let those tools share front end L1 / L2 (std is about 64 modules that would otherwise be cold-compiled per tool).
import type { CliHost } from "../cli-host.ts";
import type { DriverHost } from "../host.ts";
import { posixDirname } from "../../hir/tree/logical-path.ts";

/** Project description in the session options fingerprint (the project argument of sessionOptionsFingerprint): generated projects differ only in files. */
export const ENTRY_PROJECT_DESCRIBE = "entry-project: extends @typelith/tsconfig, moduleDetection=force";

/** Package name of the generated project (module keys read it): all tools use the same name so the cache keys match. */
export const ENTRY_PROJECT_PACKAGE = "lith-entry";

/** Writes package.json and tsconfig.json into the existing empty directory `dir` and returns the tsconfig path. */
export function writeEntryProject(host: Pick<DriverHost, "writeFile" | "join">, dir: string, baseTsconfig: string, entry: string, inherit = false): string {
  host.writeFile(host.join(dir, "package.json"), `{"name":"${ENTRY_PROJECT_PACKAGE}","type":"module"}\n`);
  const tsconfig = host.join(dir, "tsconfig.json");
  host.writeFile(tsconfig, `${JSON.stringify({ extends: baseTsconfig, compilerOptions: { moduleDetection: "force" }, files: [entry], ...(inherit ? { include: [] } : {}) })}\n`);
  return tsconfig;
}

/** A package boundary stops inheritance of a parent project's tsconfig. */
export function entryProjectRoot(host: CliHost, entry: string): string | undefined {
  for (let dir = posixDirname(entry); dir !== posixDirname(dir); dir = posixDirname(dir)) {
    if (host.exists(host.join(dir, "tsconfig.json")) || host.exists(host.join(dir, "package.json"))) return dir;
  }
  return undefined;
}

export function inferEntry(host: CliHost): string | undefined {
  const cwd = host.cwd();
  const text = host.frontendFs.readFileUtf8(host.join(cwd, "package.json"));
  if (text) {
    let raw: unknown;
    try { raw = JSON.parse(text); }
    catch (e) { throw new Error(`${host.join(cwd, "package.json")}: ${(e as Error).message}`, { cause: e }); }
    const pkg = raw as { bin?: string | Record<string, string>; main?: string };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin ? Object.values(pkg.bin)[0] : undefined;
    const file = bin ?? pkg.main;
    if (typeof file === "string" && file) return host.join(cwd, file);
  }
  for (const path of ["src/main.tsx", "src/main.ts"]) {
    const file = host.join(cwd, path);
    if (host.exists(file)) return file;
  }
  return undefined;
}

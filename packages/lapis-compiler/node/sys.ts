// #sys on Node (the default condition; contract: src/host/sys.d.ts).
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type * as C from "../src/host/sys.js";

export function readFileSync(p: string, encoding: "utf8"): string {
  return fs.readFileSync(p, encoding);
}

export function readFileBytesSync(p: string): Uint8Array {
  return fs.readFileSync(p);
}

export function writeFileSync(p: string, data: string | Uint8Array): void {
  fs.writeFileSync(p, data);
}

export function existsSync(p: string): boolean {
  return fs.existsSync(p);
}

export function statSync(p: string, options?: C.StatOptions): C.Stats | undefined {
  return fs.statSync(p, { throwIfNoEntry: options?.throwIfNoEntry !== false });
}

export function readdirSync(p: string): string[] {
  return fs.readdirSync(p);
}

export function readdirEntriesSync(p: string): C.Dirent[] {
  return fs.readdirSync(p, { withFileTypes: true });
}

export function rmSync(p: string, options?: C.RmOptions): void {
  fs.rmSync(p, options);
}

export function realpathSync(p: string): string {
  return fs.realpathSync(p);
}

export function realpathNativeSync(p: string): string {
  return fs.realpathSync.native(p);
}

export function cwd(): string {
  return process.cwd();
}

export function env(name: string): string | undefined {
  return process.env[name];
}

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

// The package directory: upward from this module (node/sys.ts in the sources, dist/lapis-compiler/node/sys.js built) to the
// directory whose package.json names @lapisui/compiler.
let packageDir: string | undefined;
function lapisCompilerDir(): string {
  if (packageDir !== undefined) return packageDir;
  for (let dir = path.dirname(fileURLToPath(import.meta.url)); ; dir = path.dirname(dir)) {
    const pj = path.join(dir, "package.json");
    if (fs.existsSync(pj) && (JSON.parse(fs.readFileSync(pj, "utf8")) as { name?: string }).name === "@lapisui/compiler") return (packageDir = dir);
    if (path.dirname(dir) === dir) throw new Error("@lapisui/compiler: cannot find its package directory above " + fileURLToPath(import.meta.url));
  }
}

export function packageDataFile(name: string): string {
  return path.join(lapisCompilerDir(), "data", name);
}

readFileSync satisfies typeof C.readFileSync;
readFileBytesSync satisfies typeof C.readFileBytesSync;
writeFileSync satisfies typeof C.writeFileSync;
existsSync satisfies typeof C.existsSync;
statSync satisfies typeof C.statSync;
readdirSync satisfies typeof C.readdirSync;
readdirEntriesSync satisfies typeof C.readdirEntriesSync;
rmSync satisfies typeof C.rmSync;
realpathSync satisfies typeof C.realpathSync;
realpathNativeSync satisfies typeof C.realpathNativeSync;
cwd satisfies typeof C.cwd;
env satisfies typeof C.env;
sha256Hex satisfies typeof C.sha256Hex;
packageDataFile satisfies typeof C.packageDataFile;

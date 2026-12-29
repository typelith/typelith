// #sys in a native Typelith program (the `lith` condition; contract: sys.d.ts): lith:fs, lith:process, lith:path, lith:crypto.
// Compiled by Typelith only (tsconfig.json excludes it: Node has no lith:* modules).
import * as fs from "lith:fs";
import * as proc from "lith:process";
import * as crypto from "lith:crypto";
import { join } from "lith:path";
import type * as C from "./sys.js";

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
  return fs.statSync(p, options);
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

/** lith:fs realpathSync is realpath(3) already. */
export function realpathNativeSync(p: string): string {
  return fs.realpathSync(p);
}

export function cwd(): string {
  return proc.cwd();
}

export function env(name: string): string | undefined {
  return proc.env[name];
}

export function sha256Hex(data: Uint8Array): string {
  return crypto.toHex(crypto.hash("sha256", data));
}

/** A file of this package's data/: the macro host tells the macro where its package is (TirMacroContext.packageDir). */
export function packageDataFile(name: string, packageDir: string): string {
  if (packageDir === "") throw new Error("@lapisui/compiler: its package directory is not known, so data/" + name + " cannot be read");
  return join(packageDir, "data", name);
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

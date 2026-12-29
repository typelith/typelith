import type { DriverHost } from "../host.ts";
import { posixJoin } from "../../fe/spec/module-keys.ts";

/** In a project with `"lith": { "editorTypes": true }`, whose tsconfig.json includes it. */
export const EDITOR_TYPES = ".lith/types.d.ts";

/**
 * Leads the editor, and a `tsc` of the user, from the project `dir` to the declarations of the library in this toolchain. The path in the
 * file is one of this machine, so git ignores it, and every command that compiles the project writes it again when it is another. The
 * compiler has the library anyway and builds without the file.
 */
export function writeEditorTypes(host: Pick<DriverHost, "readFileIfExists" | "writeFile" | "mkdirp">, dir: string, stdRoot: string): void {
  const path = posixJoin(dir, EDITOR_TYPES), ignored = posixJoin(dir, ".lith/.gitignore"), have = host.readFileIfExists(path);
  const text = `// Written by lith for the editor\n/// <reference path="${stdRoot.replaceAll("\\", "/")}/types.d.ts" />\n`;
  if (have !== undefined && new TextDecoder().decode(have) === text) return;
  try {
    host.mkdirp(posixJoin(dir, ".lith"));
    if (host.readFileIfExists(ignored) === undefined) host.writeFile(ignored, "/types.d.ts\n");
    host.writeFile(path, text);
  } catch { /* a source tree that cannot be written to is no reason to fail a build */ }
}

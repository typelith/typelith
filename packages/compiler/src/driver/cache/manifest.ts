// What of a package.json decides how its package is compiled. Two published versions often differ in nothing else than their number, and a
// program made of the one then serves the other.
import { DEPENDENCY_TABLES, MANIFEST_FIELDS, parseManifest, record } from "../../fe/spec/package-manifest.ts";
import { localDependency } from "../../fe/spec/resources.ts";
import { sha256Utf8 } from "../../hir/shared/hash.ts";
import { macroOptionsJson } from "../workers/macro-worker-program.ts";
import { hashParts } from "./keys.ts";

/** Of a text that is no object of JSON everything counts. The order inside a field does: conditions are tried in it. */
export function manifestDigest(text: string): string {
  const manifest = parseManifest(text);
  if (manifest === undefined) return sha256Utf8(text);
  const parts = MANIFEST_FIELDS.map(field => macroOptionsJson(manifest[field]));
  for (const table of DEPENDENCY_TABLES) for (const [name, range] of Object.entries(record(manifest[table]) ?? {})) {
    if (localDependency("/", range) !== undefined) parts.push(table, name, String(range));
  }
  return hashParts("lith:manifest", parts);
}

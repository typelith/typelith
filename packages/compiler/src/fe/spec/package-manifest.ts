// The package.json files of what is compiled. The front end reads them through `parseManifest` alone, whose type has just the fields listed here:
// the cache of macro programs compares these, so a field that is read but not listed would leave a stale program.

/** The checker resolves by those of the second line and by `name` and `type`; a test of crates/lith-checker compares the list with what it reads. */
export const MANIFEST_FIELDS = [
  "name", "type", "lith", "sideEffects", "workspaces",
  "exports", "imports", "main", "types", "typings", "typesVersions", "tsconfig", "typescript",
] as const;
/** Tables of which only a directory counts (`file:`, `link:`): it is where the package is found. What a range led to is compared by content. */
export const DEPENDENCY_TABLES = ["dependencies", "devDependencies", "peerDependencies"] as const;

/** These belong to a package entry, not to the declarations of a binding. */
export const ANDROID_FIELDS = ["permissions", "components", "queries"] as const;

export type Manifest = { readonly [field in (typeof MANIFEST_FIELDS)[number] | (typeof DEPENDENCY_TABLES)[number]]?: unknown };

export function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** A package.json that is no object of JSON (it may be half written) is read as absent. */
export function parseManifest(text: string | undefined): Manifest | undefined {
  try {
    return text === undefined ? undefined : record(JSON.parse(text));
  } catch {
    return undefined;
  }
}

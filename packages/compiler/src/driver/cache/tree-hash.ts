// Content hash of a source tree for the tier0 version items, one definition for both hosts (the
// Node host hashes the compiler's own source groups and the std package; the native host hashes the std package of its
// toolchain prefix).
//   sha256( every file under the entries, sorted bytewise by its path relative to `base`: "<file sha256>  <path>\n" )
// node_modules is skipped; symbolic links count as their targets (not following them would leave linked files out).
// Paths are relative to `base`, so the hash does not depend on where the tree is (D6).

/** What the hash needs from a file system. `entries` follow symbolic links (a link to a directory is a directory). */
export interface TreeFs {
  readonly entries: (dir: string) => readonly { readonly name: string; readonly kind: "file" | "dir" | "other" }[];
  readonly isFile: (path: string) => boolean;
  /** Lower-case hex sha256 of the file's bytes. */
  readonly fileSha256: (path: string) => string;
  /** Lower-case hex sha256 of a UTF-8 string. */
  readonly sha256: (text: string) => string;
  /**
   * Optional memo over a whole tree (the Node host's startup cache, host-node/src/cache-inputs.mjs): given the sorted file
   * list it returns the hash `compute()` would return, calling `compute` whenever it cannot prove the files unchanged.
   */
  readonly memoTree?: ((base: string, files: readonly string[], compute: () => string) => string) | undefined;
}

const at = (base: string, rel: string): string => (rel === "" ? base : `${base}/${rel}`);

function collect(fs: TreeFs, base: string, rel: string, out: string[]): void {
  if (fs.isFile(at(base, rel))) {
    out.push(rel);
    return;
  }
  for (const e of fs.entries(at(base, rel))) {
    if (e.name === "node_modules") continue;
    const p = rel === "" ? e.name : `${rel}/${e.name}`;
    if (e.kind === "dir") collect(fs, base, p, out);
    else if (e.kind === "file") out.push(p);
  }
}

/** UTF-8 encodes a lone surrogate as U+FFFD (TextEncoder), so it sorts as that code point. */
function codePointAtUtf8(s: string, i: number): number {
  const c = s.codePointAt(i)!;
  return c >= 0xd800 && c <= 0xdfff ? 0xfffd : c;
}

/**
 * Bytewise order of the UTF-8 encodings (the order build.sh's `LC_ALL=C sort` gives). UTF-8 preserves code point order, so
 * this compares code points without encoding (sorting a tree used to allocate two TextEncoder buffers per comparison).
 */
export function compareUtf8(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const x = codePointAtUtf8(a, i);
    const y = codePointAtUtf8(b, j);
    if (x !== y) return x - y;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  return (a.length - i) - (b.length - j);
}

/** The files under `entries` (paths relative to `base`, "/"-separated), in hash order. */
export function treeFiles(fs: TreeFs, base: string, entries: readonly string[]): string[] {
  const rows: string[] = [];
  for (const e of entries) collect(fs, base, e, rows);
  rows.sort(compareUtf8);
  return rows;
}

/** What the hash of `rows` (treeFiles) is taken of. */
export function treeManifest(fs: TreeFs, base: string, rows: readonly string[]): string {
  let manifest = "";
  for (const r of rows) manifest += `${fs.fileSha256(at(base, r))}  ${r}\n`;
  return manifest;
}

/** The hash of the files under `entries` (paths relative to `base`, "/"-separated; "" is `base` itself). */
export function treeHash(fs: TreeFs, base: string, entries: readonly string[]): string {
  const rows = treeFiles(fs, base, entries);
  const compute = (): string => fs.sha256(treeManifest(fs, base, rows));
  return fs.memoTree === undefined ? compute() : fs.memoTree(base, rows, compute);
}

/** CacheInputs.stdLibDts: the std declaration library and the @typelith/tsconfig directory, each relative to itself, combined. */
export function stdLibDtsHash(fs: TreeFs, stdRoot: string, tsconfigDir: string): string {
  return fs.sha256(`${treeHash(fs, stdRoot, ["lib"])}\n${treeHash(fs, tsconfigDir, [""])}\n`);
}

// Fingerprints the Node host gives the tier0 cache: content hashes of the compiler source trees, std, the checker and libLLVM, and the default cache root.
// The driver (compiler/src/driver/cache/keys.ts) only combines these strings into version items. The Node host runs from source, next to this package, so it hashes the source trees.
// The native lith reads the same set of hashes from the build stamp bound to its binary.
//
// Source tree hash:
//   sha256( every file under the trees, sorted bytewise by path relative to packages: "<file sha256>  <path>\n" ), node_modules skipped.

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { writeFileAtomicSync } from "./atomic-file.mjs";
import { defaultCacheDir } from "./cache-root.mjs";
import { fileSha256 } from "./file-hash.mjs";
import { stdLibDtsHash, treeFiles, treeHash as driverTreeHash } from "../../compiler/src/driver/cache/tree-hash.ts";

const PACKAGES = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** Sources covered by each version item (relative to packages). The two fe trees, m5-abi.gen.ts and util/target.ts import only each other (checked by compiler/test/driver-cache.test.mjs). */
export const SOURCE_GROUPS = {
  // The `tir` and `hir` records are written and read by driver/cache: a change of their layout has to miss the old ones.
  fe: ["compiler/src/fe", "compiler/src/hir", "compiler/src/emit/ir/m5-abi.gen.ts", "compiler/src/util/target.ts",
    ...["cache/frontend-store.ts", "cache/record-reader.ts", "cache/keys.ts", "cache/store.ts", "workers/macro-worker-program.ts"].map(f => `compiler/src/driver/${f}`)],
  // L5 resolves objects before LLVM text exists, so its version covers M1–M5 as well.
  llvm: ["compiler/src", "llvm/src"],
};

export { defaultCacheDir, fileSha256 };

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/**
 * Startup memo of tree hashes: the key is the path and stat fingerprint (size, mtime, ctime, inode, device) of every file under the trees, the value is the result of treeHash.
 * A hit reads no source file (each CLI start would otherwise read and hash several hundred compiler source files). Reliability rests on ctime: changing content updates ctime, and
 * user tools cannot set ctime back (`touch -r`, `cp -p` and tar restore only mtime). If any file's mtime / ctime is within
 * RACY_MS of the start, the result is not memoized (the file could change again within the same clock tick without a stat change, like git's racy handling). One in-process layer and one under
 * host-hashes/ in the cache root; without a usable cache root only the in-process layer remains. The hash itself is always the hash of the content.
 */
const RACY_MS = 2000n;
const treeMemo = new Map();
export const treeMemoStats = { hits: 0, misses: 0, fileReads: 0 };

function treeMemoDir() {
  try {
    return join(defaultCacheDir(), "host-hashes");
  } catch {
    return undefined;
  }
}

function memoTree(base, files, compute) {
  const start = BigInt(Date.now()) * 1000000n;
  let fingerprint = `lith:tree-memo:v2\0${base}\0`;
  let racy = false;
  for (const f of files) {
    const st = statSync(join(base, f), { bigint: true });
    fingerprint += `${f}\0${st.size}\0${st.mtimeNs}\0${st.ctimeNs}\0${st.ino}\0${st.dev}\n`;
    if (st.mtimeNs > start - RACY_MS * 1000000n || st.ctimeNs > start - RACY_MS * 1000000n) racy = true;
  }
  const key = sha256(fingerprint);
  const known = racy ? undefined : treeMemo.get(key);
  if (known !== undefined) {
    treeMemoStats.hits++;
    return known;
  }
  const dir = racy ? undefined : treeMemoDir();
  const file = dir === undefined ? undefined : join(dir, `tree-${key}`);
  if (file !== undefined) {
    try {
      const record = readFileSync(file, "utf8");
      const saved = record.slice(0, 64);
      if (/^[0-9a-f]{64}$/.test(saved) && record.slice(64) === sha256(key + saved)) {
        treeMemoStats.hits++;
        treeMemo.set(key, saved);
        return saved;
      }
    } catch { /* no memo: computed below */ }
  }
  treeMemoStats.misses++;
  const hash = compute();
  if (!racy) {
    treeMemo.set(key, hash);
    if (file !== undefined) {
      try {
        mkdirSync(dir, { recursive: true });
        writeFileAtomicSync(file, hash + sha256(key + hash));
      } catch { /* cache root not writable: only one memo layer less */ }
    }
  }
  return hash;
}

/** The driver's TreeFs (driver/cache/tree-hash.ts) over node:fs. */
export const NODE_TREE_FS = {
  entries: (dir) => readdirSync(dir, { withFileTypes: true }).map((e) => {
    // Symlinks count as their targets
    const kind = e.isSymbolicLink() ? statSync(join(dir, e.name), { throwIfNoEntry: false }) : e;
    return { name: e.name, kind: kind?.isDirectory() ? "dir" : kind?.isFile() ? "file" : "other" };
  }),
  isFile: (p) => statSync(p).isFile(),
  fileSha256: (p) => {
    treeMemoStats.fileReads++;
    return fileSha256(p);
  },
  sha256: (t) => sha256(t),
  memoTree,
};

/** Content hash of a set of files / directories (absolute paths); paths in the listing are relative to `base`, independent of the checkout location. Defined in driver/cache/tree-hash.ts. */
export function treeHash(base, entries) {
  return driverTreeHash(NODE_TREE_FS, base, entries.map((e) => relative(base, e).split(sep).join("/")));
}

// The adapters which select and supply compiler inputs belong to every group.
const hostDirs = (packages) => ["host-node/src", "host-native/src"].filter(dir =>
    statSync(join(packages, dir), { throwIfNoEntry: false })?.isDirectory());

// Stamp writers observe the checkout on each call. Both hosts consume the same groups.
export function compilerSourceHashes(root = resolve(PACKAGES, "..")) {
  const packages = join(root, "packages");
  const hosts = hostDirs(packages);
  const glue = driverTreeHash(NODE_TREE_FS, packages, hosts);
  const group = g => sha256(glue + driverTreeHash(NODE_TREE_FS, packages, SOURCE_GROUPS[g]));
  return { feSource: group("fe"), llvmSource: group("llvm") };
}

/**
 * The hashes of the sources this process runs. It loaded them before they are hashed: when one was edited since it `started`, the
 * code may be older than the text, so its entries get keys that no other process has.
 */
export function loadedSourceHashes(root = resolve(PACKAGES, ".."), started = performance.timeOrigin) {
  const hashes = compilerSourceHashes(root);
  const packages = join(root, "packages");
  const files = treeFiles(NODE_TREE_FS, packages, [...hostDirs(packages), ...SOURCE_GROUPS.llvm]);
  if (!files.some(f => statSync(join(packages, f)).ctimeMs > started)) return hashes;
  const own = (hash) => sha256(`${hash} edited while loading ${process.pid} ${started}`);
  return { feSource: own(hashes.feSource), llvmSource: own(hashes.llvmSource) };
}

// The CLI may already have loaded LLVM. Never relabel that process after
// an installation change. A fresh process can select the new generation.
const compiler = {};
function llvmDigest(path) {
  const real = realpathSync(path);
  const digest = fileSha256(real);
  compiler.llvm ??= { real, digest };
  if (compiler.llvm.real !== real || compiler.llvm.digest !== digest)
    throw new Error("libLLVM changed, restart the compiler");
  return digest;
}

/**
 * CacheInputs (keys.ts): `checker` names the checker (for this host the binary that has it), `libllvm` the library Llvm.open uses (undefined for a front-end-only run), `stdRoot` the std package
 * the front end compiles, `options` the caller's session options fingerprint (equal fingerprints must mean equal options).
 */
export function nodeCacheInputs({ checker, libllvm, stdRoot, options }) {
  // Inputs are resolved with realpath first: when a symlink changes target, the hash follows.
  const std = realpathSync(resolve(stdRoot));
  compiler.sources ??= loadedSourceHashes();
  return {
    ...compiler.sources,
    checker: fileSha256(checker),
    // No libLLVM (`lith check`, front end only): the L6 version item is meaningless; use a string that cannot equal a real hash
    libllvm: libllvm === undefined ? "(no libLLVM: front end only)" : llvmDigest(libllvm),
    // The std package and @typelith/tsconfig (the required checker switches) are hashed relative to their own directories, then combined
    stdLibDts: stdLibDtsHash(NODE_TREE_FS, std, join(PACKAGES, "tsconfig")),
    options,
  };
}

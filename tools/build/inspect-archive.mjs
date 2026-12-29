import { appModulesOf, appDeclarations } from "../../packages/compiler/src/driver/project/app-modules.ts";
import { shardIndex } from "../../packages/compiler/src/driver/toolchain/archive.ts";
import { cpSync, readFileSync, writeFileSync, mkdtempDisposableSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { inspectStd } from "./inspect-std.mjs";

export function inspectArchive(root, prefix, triple) {
  const dir = join(prefix, "lib/lith", triple);
  const { rows } = shardIndex(dir, triple, readFileSync(join(dir, "manifest.json"), "utf8"),
    readFileSync(join(dir, "abi-manifest.json"), "utf8"), "inspect");
  using work = mkdtempDisposableSync(join(dir, ".inspect-"));
  const tmp = work.path;
  // Compile the inspect-only std against the actual native methods of this shard.
  // Keep the same source coordinates for breakpoints and leave the ordinary tree untouched.
  const std = join(tmp, "inspect-std");
  // Ship only the compiler inputs. The checkout-only rt/ notes contain
  // relative links to repository docs that do not exist in a prefix.
  const source = join(root, "packages/std");
  const development = new Set(["node_modules", "rt", "test"].map(name => join(source, name)));
  cpSync(source, std, { recursive: true, filter: path => !development.has(path) && !path.endsWith(".md") });
  inspectStd(std);
  const [system] = appModulesOf(rows.filter(row => row.m === "lith:internal:system"));
  writeFileSync(join(std, "internal-system.d.ts"), appDeclarations(system));
  rmSync(join(dir, "inspect-std"), { recursive: true, force: true });
  renameSync(std, join(dir, "inspect-std"));
}

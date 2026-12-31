// The project that lith is built from.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MACRO_COMPILER_SUBPATHS } from "../../packages/compiler/src/driver/workers/macro-worker-program.ts";

/**
 * Makes the project in a new directory. `home` belongs to the compiler that builds it. `ownMacros`: the compiler gets the macros it needs
 * compiled in, because it cannot load any.
 */
export function selfhostProject(root, home, ownMacros) {
  const dir = mkdtempSync(join(tmpdir(), "lith-selfhost-"));
  // the program's Intl locales are those of the package it is built as: the compiler's own, whose plural rules its macros use
  const { lith } = JSON.parse(readFileSync(join(root, "packages/host-native/package.json"), "utf8"));
  writeFileSync(join(dir, "package.json"), `${JSON.stringify({ name: "lith-selfhost-entry", type: "module", lith })}\n`);
  // The entry imports .ts specifiers, so noEmit
  const compilerOptions = { lib: ["esnext", "lith.web", "lith", "lith.ffi"], moduleDetection: "force", allowImportingTsExtensions: true, noEmit: true,
    ...(ownMacros ? { paths: { "#own-macros": [join(root, "packages/host-native/src/own-macros-stage1.ts")],
      ...Object.fromEntries(MACRO_COMPILER_SUBPATHS.map(([name, file]) => [name, [join(root, "packages/compiler/src", file)]])) } } : {}) };
  const cfg = { extends: join(home, "lib/lith/tsconfig/tsconfig.json"), compilerOptions, files: [join(root, "packages/host-native/bin/lith.ts")] };
  writeFileSync(join(dir, "tsconfig.json"), `${JSON.stringify(cfg)}\n`);
  return dir;
}

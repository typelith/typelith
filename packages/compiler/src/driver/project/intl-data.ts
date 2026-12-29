// @typelith/compiler/driver: data pack for native Intl.
// The program root (m5-program-units.ts) defines `lith_intl_data` / `lith_intl_data_len`, which lith-core reads (kernel/intl_data.rs). When the program uses
// native entries with Intl feature groups (intlGroupsOf in m5-native-app.ts; the groups come from `intl` in the manifest rows), this module supplies the data pack file and the program root
// links it in with `.incbin`. Otherwise the root only emits placeholder symbols of length 0. Use without a generator fails the build (intlDataProviderFor).
//
//   Locales  `"lith": { "locales": [...] }` of the nearest package.json at or above the entry, else ["en"].
//   Generate crates/lith-intl-datagen (`--locales a,b --groups g,h --out <file>`); the caller supplies its path and identity (IntlDatagen).
//   Cache    Tier0Store intl, atomic writes; each input set is generated once (processes share the cache root).

import type { IntlDataFile } from "../../emit/runtime/m5-native-app.ts";
import type { ReadonlyFileSystem } from "../../fe/base.ts";
import { openTier0 } from "../cache/store.ts";
import { hashParts } from "../cache/keys.ts";
import type { DriverHost } from "../host.ts";
import { readProjectLithConfig } from "./lith-config.ts";

export const DEFAULT_LOCALES: readonly string[] = ["en"];

/** Data generator: the executable and its identity (hash of the binary, part of the cache key, so a new generator gives a new key). */
export interface IntlDatagen {
  readonly exe: string;
  readonly id: string;
}


/** No data generator found: `problem` says where it was looked for and how to fix it (from the host's locateIntlDatagen or the check in the prefix). */
export interface IntlDatagenMissing {
  readonly problem: string;
}

export function isIntlDatagenMissing(gen: IntlDatagen | IntlDatagenMissing): gen is IntlDatagenMissing {
  return "problem" in gen;
}

/** The program root calls this when it needs a data pack (feature groups sorted by name, not empty). `workDir` is the work directory of this build (the generator writes there first). Undefined: the program is loaded into a process that has the data. */
export type IntlDataProvider = (groups: readonly string[], workDir: string) => IntlDataFile | undefined;

/**
 * Locales of the program: `"lith": { "locales": [...] }` of the nearest `package.json` at or above the entry, read by the shared configuration parser `driver/project/lith-config.ts`;
 * DEFAULT_LOCALES if there is none.
 */
export function programLocales(host: Pick<DriverHost, "exists" | "readFile" | "join">, entry: string): string[] {
  const decoder = new TextDecoder();
  const readFileBytes = (path: string): Uint8Array | undefined => (host.exists(path) ? host.readFile(path) : undefined);
  const fs: ReadonlyFileSystem = {
    readFileBytes,
    readFileUtf8: (path: string): string | undefined => { const bytes = readFileBytes(path); return bytes && decoder.decode(bytes); },
    fileExists: (path: string): boolean => host.exists(path),
    directoryExists: (path: string): boolean => host.exists(path),
    realpath: (path: string): string => path,
  };
  const locales = readProjectLithConfig(fs, entry)?.config?.locales;
  return locales === undefined ? [...DEFAULT_LOCALES] : [...locales];
}

/** Gets the data pack by (generator, locales, feature groups). With `cacheDir` undefined (`--no-cache`) it generates directly in workDir and does not use the disk Tier0 cache. */
export function intlDataFile(
  host: Pick<DriverHost, "exists" | "readFile" | "readFileIfExists" | "writeFileAtomic" | "mkdirp" | "run" | "join" | "env" | "cacheFs"> & { readonly stderr?: (text: string) => void },
  gen: IntlDatagen, cacheDir: string | undefined, locales: readonly string[], groups: readonly string[], workDir: string,
): IntlDataFile {
  if (groups.length === 0) throw new Error("intl data: no feature groups");
  locales = [...locales].sort();
  groups = [...groups].sort();
  const key = hashParts("intl:v1", [gen.id, locales.join(","), groups.join(",")]);
  const file = host.join(workDir, `intl-data-${key}.bin`);
  const generate = (): Uint8Array => {
    const r = host.run(gen.exe, ["--locales", locales.join(","), "--groups", groups.join(","), "--out", file]);
    if (r.status !== 0 || !host.exists(file)) throw new Error(`intl data: ${gen.exe} --locales ${locales.join(",")} --groups ${groups.join(",")} failed (exit ${r.status})\n${r.stderr}`);
    return host.readFile(file);
  };
  if (cacheDir === undefined) {
    const bytes = generate();
    return { path: file, size: bytes.byteLength };
  }
  const bytes = openTier0(host, cacheDir, host.stderr).through("intl", key, () => "ICU data", generate);
  host.writeFileAtomic(file, bytes); // .incbin consumes the unwrapped bytes
  return { path: file, size: bytes.byteLength };
}

/** Provider shared by the driver and the corpus tools: the entry determines the locales; the caller supplies `gen` and `cacheDir`. */
export function intlDataProvider(
  host: Parameters<typeof intlDataFile>[0], gen: IntlDatagen, cacheDir: string | undefined, entry: string,
): IntlDataProvider {
  let locales: string[] | undefined;
  return (groups, workDir) => {
    locales ??= programLocales(host, entry);
    return intlDataFile(host, gen, cacheDir, locales, groups, workDir);
  };
}

/**
 * Provider used by the driver: without a generator, a program that uses Intl data fails at build time (no empty pack is linked). A program without Intl never calls the provider, by reachability.
 */
export function intlDataProviderFor(
  host: Parameters<typeof intlDataFile>[0], gen: IntlDatagen | IntlDatagenMissing, cacheDir: string | undefined, entry: string,
): IntlDataProvider {
  if (!isIntlDatagenMissing(gen)) return intlDataProvider(host, gen, cacheDir, entry);
  return (groups) => {
    throw new Error(
      `This program uses Intl (feature groups: ${groups.join(", ")}) but the ICU data generator lith-intl-datagen was not found: ${gen.problem}.\n`
      + "In a lith checkout without LITH_HOME (Node host): build it with `cargo build --release --locked -p lith-intl-datagen` at its root "
      + "and set LITH_INTL_DATAGEN=<checkout>/target/release/lith-intl-datagen (corpus-run builds it itself with LITH_INTL_DATAGEN_BUILD=1). "
      + "With a toolchain prefix (LITH_HOME, or the native lith): reassemble it with `node tools/lith-native.mjs prefix` in a lith checkout, "
      + "or install bin/lith-intl-datagen with bin/lith-intl-datagen.id (its sha256) in the prefix.",
    );
  };
}

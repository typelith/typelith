// @typelith/compiler/driver: data pack for native Intl.
// The program root (m5-program-units.ts) defines `lith_intl_data` / `lith_intl_data_len`, which lith-core reads (kernel/intl_data.rs). When the program uses
// native entries with Intl feature groups (intlGroupsOf in m5-native-app.ts; the groups come from `intl` in the manifest rows), this module supplies the data pack file and the program root
// links it in with `.incbin`. Otherwise the root only emits placeholder symbols of length 0. The generator is part of the compiler.
//
//   Locales  `"lith": { "locales": [...] }` of the nearest package.json at or above the entry, else ["en"].
//   Generate `host.intlData`: crates/lith-intl-datagen, which is linked into the compiler.
//   Cache    Tier0Store intl, atomic writes; each input set is generated once (processes share the cache root).

import type { IntlDataFile } from "../../emit/runtime/m5-native-app.ts";
import type { ReadonlyFileSystem } from "../../fe/base.ts";
import { openTier0 } from "../cache/store.ts";
import { hashParts } from "../cache/keys.ts";
import { Sha256 } from "../../hir/shared/hash.ts";
import type { DriverHost } from "../host.ts";
import { readProjectLithConfig } from "./lith-config.ts";

export const DEFAULT_LOCALES: readonly string[] = ["en"];

/** The argument with which a native `lith` writes a data package for the Node host: `<locales> <groups> <file>`, lists by commas. */
export const INTL_DATA = "--internal-intl-data";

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
  host: Pick<DriverHost, "readFile" | "readFileIfExists" | "writeFileAtomic" | "mkdirp" | "join" | "env" | "cacheFs" | "intlData"> & { readonly stderr?: (text: string) => void },
  cacheDir: string | undefined, locales: readonly string[], groups: readonly string[], workDir: string,
): IntlDataFile {
  if (groups.length === 0) throw new Error("intl data: no feature groups");
  locales = [...locales].sort();
  groups = [...groups].sort();
  const key = hashParts("intl:v1", [host.intlData.id(), locales.join(","), groups.join(",")]);
  // Named by what it holds: the program root names the file, not its bytes, so the name has to change when they do and only then
  const fileOf = (bytes: Uint8Array): string => host.join(workDir, `intl-data-${new Sha256().updateBytes(bytes).digestHex()}.bin`);
  const generate = (): Uint8Array => host.intlData.generate(locales, groups);
  if (cacheDir === undefined) {
    const bytes = generate();
    const file = fileOf(bytes);
    host.writeFileAtomic(file, bytes);
    return { path: file, size: bytes.byteLength };
  }
  const bytes = openTier0(host, cacheDir, host.stderr).through("intl", key, () => "ICU data", generate);
  const file = fileOf(bytes);
  host.writeFileAtomic(file, bytes); // .incbin consumes the unwrapped bytes
  return { path: file, size: bytes.byteLength };
}

/** Provider shared by the driver and the corpus tools: the entry determines the locales. A program without Intl never calls it. */
export function intlDataProvider(
  host: Parameters<typeof intlDataFile>[0] & Pick<DriverHost, "exists">, cacheDir: string | undefined, entry: string,
): IntlDataProvider {
  let locales: string[] | undefined;
  return (groups, workDir) => {
    locales ??= programLocales(host, entry);
    return intlDataFile(host, cacheDir, locales, groups, workDir);
  };
}


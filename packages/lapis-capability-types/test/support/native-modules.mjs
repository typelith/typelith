// The native application modules (`lith:native:<name>`: lith:native:secret-service, …) the way the driver derives them: from the
// shard catalog of the toolchain prefix (installedIndex → appModulesOf), written as content-addressed .d.ts by
// the driver's own writeAppModules. Tests that compile Lapis packages through the frontend or the checker without the driver pass
// these (the `appModules` of a ProjectSpec, or the .d.ts files as extra roots). Prefix: LITH_HOME, else out/toolchain/<triple>
// of the checkout (`npm run build` / `node tools/lith-native.mjs prefix`); missing → an error, not a silent skip.
// A prefix of other sources is refused: in a checkout another branch was built in, its declarations are that branch's, and a
// test run without ts-loader.mjs has nothing else that looks.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { installedIndex, rustTriple } from "../../../compiler/src/driver/project/prefix.ts";
import { appModulesOf, writeAppModules } from "../../../compiler/src/driver/project/app-modules.ts";
import { sha256Utf8 } from "../../../compiler/src/hir/shared/hash.ts";
import { refuseStale } from "../../../../tools/build/archive-check.mjs";

const LITH = resolve(import.meta.dirname, "../../../..");

const CROSS_HOST_DECLS = [
  { specifier: "lith:native:av", ownerPackage: "@lapisui/audio", file: join(LITH, "packages/audio/types/lith-native-av.d.ts") },
  { specifier: "lith:native:secret-service", ownerPackage: "@lapisui/keychain", file: join(LITH, "packages/keychain/types/lith-native-secret-service.d.ts") },
  { specifier: "lith:native:winrt", ownerPackage: "@typelith/bindgen-windows", file: join(LITH, "packages/bindgen-windows/types/lith-native-winrt.d.ts") },
  { specifier: "lith:native:swift", ownerPackage: "@typelith/bindgen-darwin", file: join(LITH, "packages/bindgen-darwin/types/lith-native-swift.d.ts") },
  { specifier: "lith:native:jni", ownerPackage: "@typelith/bindgen-android", file: join(LITH, "packages/bindgen-android/types/lith-native-jni.d.ts") },
];

/** @returns {{ specifier: string, ownerPackage?: string, file: string, hash: string }[]} the driver's AppModuleFile list */
export function nativeAppModules(root = LITH) {
  refuseStale(root);
  const triple = rustTriple(process.platform, process.arch);
  const prefix = process.env.LITH_HOME ?? join(root, "out/toolchain", triple);
  const dir = mkdtempSync(join(tmpdir(), "native-modules-"));
  const host = {
    platform: process.platform, arch: process.arch, env: () => undefined, readFile: readFileSync,
    join: (...p) => join(...p), exists: existsSync, readFileIfExists: (p) => existsSync(p) ? readFileSync(p) : undefined, mkdirp: (d) => { mkdirSync(d, { recursive: true }); },
    writeFileAtomic: (file, bytes) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, bytes); },
  };
  const index = installedIndex(host, { prefix });
  if (!index) throw new Error(`${prefix} has no shard catalog for ${triple}: build the toolchain prefix (node tools/lith-native.mjs prefix)`);
  const written = writeAppModules(host, dir, appModulesOf(index.rows));
  const have = new Set(written.map((m) => m.specifier));
  // Cross-host native facades (dbus, winrt, jni) may be absent from this liblith.a; supply the checked-in facades.
  for (const extra of CROSS_HOST_DECLS) {
    if (have.has(extra.specifier) || !existsSync(extra.file)) continue;
    written.push({ specifier: extra.specifier, ownerPackage: extra.ownerPackage, file: extra.file, hash: sha256Utf8(readFileSync(extra.file, "utf8")) });
  }
  return written;
}

// The standard library each platform's code is checked against: a native app is compiled with Typelith's own library, a web page with the
// DOM's. The two disagree (Typelith's views have no buffer parameter), so a host checked against the wrong one gives errors nobody meets
// and hides those a build gives.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { nativeAppModules } from "./native-modules.mjs";

const packages = resolve(import.meta.dirname, "../../..");
const std = join(packages, "std");
let native;
const nativeDeclarations = () => native ??= nativeAppModules().map(m => m.file);

/** The `lib` of a lith build for `os`; no `os`: a platform without a host of its own. */
export function lithLib(os) {
  const real = os === "linux" || os === "android" || os === "windows" || os === "macos"; // hosts on lith:fs, lith:ffi and the native modules
  return ["esnext", "lith.web", ...(real ? ["lith"] : []), ...(os === "windows" ? ["lith.ffi"] : [])];
}

const isNative = target => ["ios", "macos", "darwin", "android", "linux", "windows"].includes(target);

/** The customConditions of a build for `target`; "web" and "browser" are the same, any other name has none. */
export function conditionsOf(target) {
  if (target === "web" || target === "browser") return ["browser"];
  if (!isNative(target)) return [];
  return ["lith", "lith-" + target, ...(target === "ios" || target === "macos" ? ["lith-darwin"] : [])];
}

/** `lithLib(target)`, or the DOM's library where there is no native build, as tsconfig options and root files for a stock the checker. The
 * `lith:*` modules are one declaration file, so the checker cannot refuse lith:ffi where only `lith` is asked for: native.test.mjs does. */
export function libraryOf(target) {
  if (!isNative(target)) return { compilerOptions: { lib: ["ESNext", "DOM", "DOM.Iterable"] }, files: [...nativeDeclarations(), join(std, "lith-modules.d.ts")] };
  const files = { esnext: "lib/lib.esnext.d.ts", "lith.web": "lib/lith.web.d.ts", lith: "lith-modules.d.ts", "lith.ffi": "lith-modules.d.ts" };
  // Every native @lapisui/app reads the licences of the build from lith:process
  return { compilerOptions: { lib: null, noLib: true },
    files: [...new Set([...lithLib(target), "lith"].map(name => join(std, files[name]))), ...nativeDeclarations()] };
}

/** Writes `tsconfig` with the library and conditions of `target` added to a directory of its own under `parent`, and passes that directory to `use`. */
export async function withTargetConfig(parent, target, tsconfig, use) {
  const dir = mkdtempSync(join(parent, ".target-")), library = libraryOf(target);
  try {
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ ...tsconfig,
      compilerOptions: { ...tsconfig.compilerOptions, ...library.compilerOptions, customConditions: conditionsOf(target) },
      files: [...tsconfig.files ?? [], ...library.files] }));
    return await use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

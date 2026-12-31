// @typelith/compiler/driver link step: clang -fuse-ld=lld links the unit .o files, the allocator and liblith.a into an executable.
// Objects are passed in a fixed order (support units, module units by initOrder, program root), with the same command as packages/llvm/test/hello-link.test.mjs.

import { manifestOS, missingLinkMessage, missingLinkPackages, targetDescription } from "./toolchain.ts";
import { verifyDarwinObject } from "./archive.ts";
import type { EntryForm } from "../../emit/runtime/m5-program-units.ts";
import type { DriverHost } from "../host.ts";
import { manifestLinkFlags, sharedLibraries, type LinkRow, type Toolchain } from "../project/prefix.ts";

/**
 * Arguments of the link command: `links` are the link rows of the liblith.a manifest (system libraries / frameworks pulled in by native app module entries, e.g. CoreServices on macOS),
 * merged with `tc.systemLibs` without duplicates.
 */
export function linkArgs(tc: Toolchain, objects: readonly string[], output: string, links: readonly LinkRow[], platform: string, form: EntryForm = "binary"): string[] {
  platform = tc.triple ? targetDescription(tc.triple).platform : tc.platform ?? platform;
  const extra: string[] = [];
  if (tc.napiExports) extra.push(...napiLinkFlags(platform, tc.napiExports));
  if (form === "library") {
    const darwin = platform === "darwin" || platform === "ios";
    extra.push(darwin ? "-dynamiclib" : "-shared");
    for (const name of libraryExports(links, platform)) {
      // Force the linker to extract a provider even when only the embedding app (or the JVM) references it.
      if (name !== "lith_ts_main") extra.push(darwin ? `-Wl,-u,_${name}` : `-Wl,-u,${name}`);
      if (darwin) extra.push(`-Wl,-exported_symbol,_${name}`);
    }
  }
  const have = new Set<string>();
  const flags = [...tc.systemLibs, ...manifestLinkFlags(links, platform)];
  for (let i = 0; i < flags.length; i++) {
    const f = flags[i] === "-framework" ? `-framework ${flags[++i]!}` : flags[i]!;
    if (have.has(f)) continue;
    have.add(f);
    extra.push(...f.split(" "));
  }
  const shared = sharedLibraries(links, platform, tc.liblith);
  if (platform !== "linux" && shared.length) extra.push("-Wl,--as-needed", ...shared);
  const win = platform === "win32" || platform === "windows";
  // No console window. A program started from a terminal attaches to it (lith-runtime, lith_host_main).
  if (win && form === "binary" && links.some((r) => r.os === "windows" && r.subsystem === "windows")) extra.push("-Wl,/subsystem:windows,/entry:mainCRTStartup");
  const gc = platform === "darwin" || platform === "ios" ? ["-Wl,-dead_strip"] : platform === "linux" || platform === "android" ? ["-Wl,--gc-sections"] : win ? ["-Wl,/opt:ref"] : []; // lld-link drops unreferenced COMDATs (llvm.ts comdatSections) only with /opt:ref: it is off by default when debug info is on
  return [...(tc.linkerFlags ?? ["-fuse-ld=lld", ...(win ? ["-fms-runtime-lib=dll"] : [])]), ...gc, ...objects, tc.allocator, ...(tc.providerArchives ?? []), tc.liblith, "-o", output, ...extra];
}

/**
 * C symbols exported by a library build: the embedding entry lith_ts_main and this platform's `export` rows of the liblith.a manifest (Darwin host entries; on Android JNI_OnLoad,
 * through which System.loadLibrary registers lith.lapis.LapisNative).
 */
export function libraryExports(links: readonly LinkRow[], platform: string): string[] {
  const os = manifestOS(platform);
  const out = ["lith_ts_main"];
  for (const row of links) {
    if (row.os !== os || row.export === undefined) continue;
    if (typeof row.export !== "string" || !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(row.export)) throw new Error("illegal C export name");
    if (!out.includes(row.export)) out.push(row.export);
  }
  return out;
}

/** Version script of an ELF library (linux / android): exports only [`libraryExports`], so the embedded runtime stays hidden (two libraries in one host do not collide). */
export function exportMapText(links: readonly LinkRow[], platform: string, napiList?: string): string {
  const names = new Set(libraryExports(links, platform));
  if (napiList !== undefined) {
    if (!/^\s*\{(?:\s*[A-Za-z_]\w*\s*;)+\s*\};\s*$/.test(napiList)) throw Error("Invalid Node-API export list");
    for (const name of napiList.match(/[A-Za-z_]\w*/g)!) names.add(name!);
  }
  return `{ global: ${[...names].join("; ")}; local: *; };\n`;
}

/** macOS `dsymutil` invocation for collecting object DWARF tables into `<output>.dSYM` (Apple accelerator avoids `<init>` empty-template corruption in `.debug_names`). */
export function dsymutilArgs(output: string): string[] {
  return ["--accelerator=Apple", output, "-o", `${output}.dSYM`];
}

/**
 * `tempDir`: the directory of the objects, which goes after the link. An Apple program names its objects in its debug map, and its UUID and
 * signature cover the names: without the directory the same sources give the same bytes. dsymutil then runs there and finds them.
 * Returns what dsymutil warned of: it ends with 0 also where it left an object out.
 */
export async function link(
  host: Pick<DriverHost, "runTool" | "platform" | "readFile" | "writeFile" | "cacheFs">,
  tc: Toolchain,
  objects: readonly string[],
  output: string,
  links: readonly LinkRow[],
  lineTables = false,
  form: EntryForm = "binary",
  exportMap?: string,
  tempDir?: string,
): Promise<string> {
  const platform = tc.triple ? targetDescription(tc.triple).platform : tc.platform ?? host.platform;
  const apple = platform === "darwin" || platform === "ios";
  const args = linkArgs(tc, objects, output, links, host.platform, form);
  if (apple && tempDir !== undefined) args.push("-Xlinker", "-oso_prefix", "-Xlinker", tempDir + "/");
  if (exportMap !== undefined) args.push("-Xlinker", `--version-script=${exportMap}`);
  if (tc.darwin) {
    for (const file of [...objects, tc.allocator]) verifyDarwinObject(host.readFile(file), file, tc.darwin);
  }
  // Windows ends a command line at 32767 characters, which the objects of a large program pass: they go in a response file.
  const rsp = host.platform === "win32" && args.reduce((n, a) => n + a.length + 3, tc.linker.length) > 32000 ? `${output}.rsp` : null;
  if (rsp !== null) host.writeFile(rsp, args.map(a => `"${a.replace(/["\\]/g, "\\$&")}"`).join("\n"));
  const r = await host.runTool(tc.linker, rsp === null ? args : ["--rsp-quoting=posix", `@${rsp}`]);
  if (rsp !== null) host.cacheFs.remove(rsp);
  // Asked only now, so that a link that works costs nothing more
  if (r.status !== 0 && host.platform === "linux" && platform === "linux" && tc.linkerFlags === undefined) {
    const missing = await missingLinkPackages(async arg => (await host.runTool(tc.linker, [arg])).stdout);
    if (missing.length > 0) throw new Error(missingLinkMessage(missing));
  }
  if (r.status !== 0) throw new Error(`link failed (${tc.linker}, exit code ${r.status}):\n${r.stderr}`);
  if (tc.darwin) verifyDarwinObject(host.readFile(output), output, tc.darwin, "linked");
  if (!lineTables || !apple) return "";
  if (tc.dsymutil === undefined) {
    throw new Error("dsymutil not found (bin/dsymutil of the toolchain prefix, or /usr/bin/dsymutil): macOS needs it to collect source line tables into <output>.dSYM; without it, add --no-line-tables");
  }
  const d = await host.runTool(tc.dsymutil, dsymutilArgs(output), tempDir);
  if (d.status !== 0) throw new Error(`dsymutil failed (${tc.dsymutil}, exit code ${d.status}):\n${d.stderr}`);
  return d.stderr;
}

/** Said once for a build or a watch that wants line tables: without dsymutil an Apple program is linked, and its errors have no frames. */
export function sayWithoutDsymutil(host: { stderr(text: string): void }, tc: Toolchain): void {
  if (tc.dsymutil === undefined && (tc.platform === "darwin" || tc.platform === "ios"))
    host.stderr("lith: warning: there is no dsymutil, so the stacks of errors have no frames: install the command line tools of Xcode (xcode-select --install), or build with --no-line-tables\n");
}

/** `link` for a program whose line tables go to `<output>.dSYM` if there is a dsymutil. Without a new one, an older build's goes. */
export async function linkProgram(
  host: Parameters<typeof link>[0] & { removeDir(path: string): void; stderr(text: string): void },
  tc: Toolchain, objects: readonly string[], output: string, links: readonly LinkRow[],
  lineTables: boolean, form?: EntryForm, exportMap?: string, tempDir?: string,
): Promise<void> {
  const bundle = lineTables && tc.dsymutil !== undefined;
  if (!bundle && (tc.platform === "darwin" || tc.platform === "ios")) host.removeDir(`${output}.dSYM`);
  const warned = await link(host, tc, objects, output, links, bundle, form, exportMap, tempDir);
  if (warned !== "") host.stderr(warned);
}

// These lists and the extraction anchor are generated together by napi-gen.
export function napiLinkFlags(platform: string, dir: string): string[] {
  const anchor = "LITH_NAPI_SYM_ANCHOR";
  if (platform === "win32" || platform === "windows")
    return ["-Xlinker", "/INCLUDE:" + anchor, "-Xlinker", "/DEF:" + dir + "/napi.win.def"];
  if (platform === "darwin")
    return ["-Wl,-u,_" + anchor, "-Xlinker", "-exported_symbols_list", "-Xlinker", dir + "/napi.macos.sym"];
  if (platform === "linux" || platform === "android")
    return ["-Wl,-u," + anchor, "-Xlinker", "--dynamic-list=" + dir + "/napi.elf.list"];
  throw new Error("unsupported Node-API target " + platform);
}

/** Link rows of a dev build: the console stays. */
export const forDev = (links: readonly LinkRow[]): LinkRow[] => links.map(({ subsystem: _, ...row }) => row);

// The Swift of a program's `lith bindgen swift` modules (lith-native.json `swiftSources` / `swiftModules`), compiled by
// swiftc into object files the link takes. All the generated glue is one Swift module with the toolchain's LithBindgen.swift, so the
// program has one handle table; code a package writes itself (`swiftModules`, "Module=file") is a module of its own that
// the glue imports. lith-core's dispatcher finds the glue's C entries by name, so each is named to the linker here.
import type { NativeRequirements } from "../project/app-modules.ts";
import type { CliHost } from "../cli-host.ts";
import type { TargetSpec } from "../packaging/mobile.ts";
import { MACOS_MINIMUM } from "../../util/target.ts";

const ENTRIES = ["install", "call", "call_async", "batch", "release"] as const;

export interface SwiftBuild {
  readonly objects: readonly string[];
  readonly linkFlags: readonly string[];
}

export async function buildSwift(host: Pick<CliHost, "runTool" | "join" | "arch" | "platform" | "compilerSrc">, needs: NativeRequirements,
  darwin: TargetSpec | undefined, workDir: string): Promise<SwiftBuild | undefined> {
  /** Both kinds of Swift files are `Module=path` (nativeRequirements). */
  const files = (kind: string): (readonly [module: string, file: string])[] =>
    (needs.get(kind) ?? []).map(spec => [spec.slice(0, spec.indexOf("=")), spec.slice(spec.indexOf("=") + 1)]);
  const glue = files("swiftSources");
  if (glue.length === 0) return undefined;
  if (host.platform !== "darwin") throw new Error("lith build: a `lith bindgen swift` module needs a Mac with swiftc");
  const target = darwin?.llvmTriple ?? (host.arch === "x64" ? "x86_64" : "arm64") + "-apple-macosx" + MACOS_MINIMUM;
  const xcrun = async (args: readonly string[]): Promise<string> => {
    const r = await host.runTool("/usr/bin/xcrun", ["--sdk", darwin?.sdkName ?? "macosx", ...args]);
    if (r.status !== 0) throw new Error(`swiftc failed:\n${r.stderr}`);
    return r.stdout;
  };
  const base = ["swiftc", "-target", target, "-swift-version", "5", "-O", "-wmo", "-parse-as-library", "-suppress-warnings",
    "-module-cache-path", host.join(workDir, "swift-modules")];
  const objects: string[] = [];
  const own = new Map<string, string[]>();
  for (const [name, file] of files("swiftModules")) own.set(name, [...own.get(name) ?? [], file]);
  for (const [name, files] of own) {
    const object = host.join(workDir, `swift-${name}.o`);
    await xcrun([...base, "-module-name", name, "-emit-module", "-emit-module-path", host.join(workDir, `${name}.swiftmodule`),
      "-emit-object", "-o", object, ...files]);
    objects.push(object);
  }
  const object = host.join(workDir, "swift-glue.o");
  await xcrun([...base, "-module-name", "LithSwiftGlue", "-I", workDir, "-emit-object", "-o", object, host.join(host.compilerSrc, "bindgen", "LithBindgen.swift"), ...glue.map(([, file]) => file)]);
  objects.push(object);
  // the toolchain's compatibility archives lie beside its swiftc
  const toolchain = (await xcrun(["--find", "swiftc"])).trim().replace(/bin\/swiftc$/, "lib/swift/macosx");
  // the objects name their libraries themselves (-lswiftCore …): the SDK has the stubs, the toolchain the compatibility archives
  const sdk = (await xcrun(["--show-sdk-path"])).trim();
  const linkFlags = [`-L${sdk}/usr/lib/swift`, "-L" + toolchain, "-Wl,-rpath,/usr/lib/swift"];
  for (const [module] of glue) for (const entry of ENTRIES) linkFlags.push(`-Wl,-u,_lith_bindgen_${module}_${entry}`);
  return { objects, linkFlags };
}

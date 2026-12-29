// The Swift of a program's `lith bindgen swift` modules (lith-native.json `swiftSources` / `swiftModules`), compiled by
// swiftc into object files the link takes. All the generated glue is one Swift module with one LithBindgen.swift, so the
// program has one handle table; code a package writes itself (`swiftModules`, "Module=file") is a module of its own that
// the glue imports. lith-core's dispatcher finds the glue's C entries by name, so each is named to the linker here.
import type { NativeRequirements } from "../project/app-modules.ts";
import type { DriverHost } from "../host.ts";
import type { TargetSpec } from "../packaging/mobile.ts";

const ENTRIES = ["install", "call", "call_async", "batch", "release"] as const;

export interface SwiftBuild {
  readonly objects: readonly string[];
  readonly linkFlags: readonly string[];
}

export async function buildSwift(host: Pick<DriverHost, "runTool" | "join" | "arch" | "platform">, needs: NativeRequirements,
  darwin: TargetSpec | undefined, workDir: string): Promise<SwiftBuild | undefined> {
  const sources = needs.get("swiftSources") ?? [];
  if (sources.length === 0) return undefined;
  if (host.platform !== "darwin") throw new Error("lith build: a `lith bindgen swift` module needs a Mac with swiftc");
  const target = darwin?.llvmTriple ?? (host.arch === "x64" ? "x86_64" : "arm64") + "-apple-macosx14.0";
  const xcrun = async (args: readonly string[]): Promise<string> => {
    const r = await host.runTool("/usr/bin/xcrun", ["--sdk", darwin?.sdkName ?? "macosx", ...args]);
    if (r.status !== 0) throw new Error(`swiftc failed:\n${r.stderr}`);
    return r.stdout;
  };
  const base = ["swiftc", "-target", target, "-swift-version", "5", "-O", "-wmo", "-parse-as-library", "-suppress-warnings",
    "-module-cache-path", host.join(workDir, "swift-modules")];
  const objects: string[] = [];
  const own = new Map<string, string[]>();
  for (const spec of needs.get("swiftModules") ?? []) {
    const at = spec.indexOf("=");
    const name = spec.slice(0, at);
    own.set(name, [...own.get(name) ?? [], spec.slice(at + 1)]);
  }
  for (const [name, files] of own) {
    const object = host.join(workDir, `swift-${name}.o`);
    await xcrun([...base, "-module-name", name, "-emit-module", "-emit-module-path", host.join(workDir, `${name}.swiftmodule`),
      "-emit-object", "-o", object, ...files]);
    objects.push(object);
  }
  // every bindgen output carries the same runtime file beside its glue: one of them is compiled
  const runtime = sources.filter(f => /(^|\/)LithBindgen\.swift$/.test(f));
  const glue = sources.filter(f => !runtime.includes(f));
  if (runtime.length === 0) throw new Error("lith build: swiftSources has no LithBindgen.swift (re-run lith bindgen swift)");
  const object = host.join(workDir, "swift-glue.o");
  await xcrun([...base, "-module-name", "LithSwiftGlue", "-I", workDir, "-emit-object", "-o", object, runtime[0]!, ...glue]);
  objects.push(object);
  // the toolchain's compatibility archives lie beside its swiftc
  const toolchain = (await xcrun(["--find", "swiftc"])).trim().replace(/bin\/swiftc$/, "lib/swift/macosx");
  // the objects name their libraries themselves (-lswiftCore …): the SDK has the stubs, the toolchain the compatibility archives
  const sdk = (await xcrun(["--show-sdk-path"])).trim();
  const linkFlags = [`-L${sdk}/usr/lib/swift`, "-L" + toolchain, "-Wl,-rpath,/usr/lib/swift"];
  for (const file of glue) {
    const module = /([A-Za-z0-9_]+)\.gen\.swift$/.exec(file)?.[1];
    if (module === undefined) throw new Error("lith build: not a generated <Module>.gen.swift: " + file);
    for (const entry of ENTRIES) linkFlags.push(`-Wl,-u,_lith_bindgen_${module}_${entry}`);
  }
  return { objects, linkFlags };
}

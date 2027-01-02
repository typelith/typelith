// The Swift of a program's `lith bindgen swift` modules (`swiftSources` and `swiftModules`), compiled by swiftc into object files that the link
// takes. All the generated files are one Swift module; code that a package writes itself ("Module=file") is a module of its own, which they import.
// Nothing names their classes to the linker: it keeps every class of Objective-C of an object file.
import type { NativeRequirements } from "../project/app-modules.ts";
import type { CliHost } from "../cli-host.ts";
import type { TargetSpec } from "../packaging/mobile.ts";
import { MACOS_MINIMUM } from "../../util/target.ts";

export interface SwiftBuild {
  readonly objects: readonly string[];
  readonly linkFlags: readonly string[];
}

export async function buildSwift(host: Pick<CliHost, "runTool" | "join" | "arch" | "platform" | "readFile">, needs: NativeRequirements,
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
  // the names of the classes follow from the text: two copies of one package have the same
  const texts = new Set<string>(), sources = glue.map(([, file]) => file).filter(file => {
    const text = new TextDecoder().decode(host.readFile(file)), first = !texts.has(text);
    texts.add(text);
    return first;
  });
  const object = host.join(workDir, "swift-glue.o");
  await xcrun([...base, "-module-name", "LithSwiftGlue", "-I", workDir, "-emit-object", "-o", object, ...sources]);
  objects.push(object);
  // the toolchain's compatibility archives lie beside its swiftc
  const toolchain = (await xcrun(["--find", "swiftc"])).trim().replace(/bin\/swiftc$/, "lib/swift/macosx");
  // the objects name their libraries themselves (-lswiftCore …): the SDK has the stubs, the toolchain the compatibility archives
  const sdk = (await xcrun(["--show-sdk-path"])).trim();
  return { objects, linkFlags: [`-L${sdk}/usr/lib/swift`, "-L" + toolchain, "-Wl,-rpath,/usr/lib/swift"] };
}

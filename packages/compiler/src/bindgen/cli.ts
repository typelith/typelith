// Each frontend supplies a declaration IR and optional platform tables.
// C and static DLL exports share a single FFI surface in the generated package.
import { emitExports, lowerC, type SymbolDecl } from "./clang/c.ts";
import { categoriesOf, emitObjcClasses, parseDeclarations, type Headers, type ObjcClasses, type ObjcNode } from "./clang/objc.ts";
import { reachable } from "./closure.ts";
import { emitTs, RUNTIME_FILES, vendoredRuntime } from "./emit-ts.ts";
import { IrError, ScopeNamer, Unsupported, parseIr, type Ir } from "./ir.ts";
import { chosen, emitDBusClasses, type DBusClasses } from "./dbus/dbus-emit.ts";
import { DBusXmlError, parseIntrospection } from "./dbus/dbus-xml.ts";
import { emitJavaClasses, matchingClasses, type JavaClasses, type JavaThread, type JavaThreads } from "./jvm/jvm-emit.ts";
import { readClasses, type ClassFile } from "./jvm/jvm-class.ts";
import { JvmFormatError } from "../util/jvm-signature.ts";
import { emitSwift } from "./swift/swift-emit.ts";
import { lowerSwift, type ApplePlatform, type Lowered } from "./swift/swift-lower.ts";
import { parseSwiftInterface, SwiftSyntaxError } from "./swift/swift-syntax.ts";
import { lowerImports } from "./windows/win32.ts";
import { emitData, lowerData, type DataDecl } from "./windows/win32-data.ts";
import { emitWindowsClasses, type WindowsClasses } from "./windows/winmd-emit.ts";
import { readWinmd, WinmdFormatError, type Winmd } from "./windows/winmd-read.ts";
import { NATIVE_KINDS, type NativeKind } from "../util/native-kind.ts";

export const BINDGEN_USAGE = `Output uses @typelith/bindgen-runtime when its package declares it, else gets its own runtime/ copy; --shared-runtime / --vendor-runtime force either. Usage:
  --no-batch omits the batch call class. --members Class=method,… selects WinMD and D-Bus members by projected name (including get/set/on).
  --members-file <path> holds one --members value per line.
  An Android member may carry its JVM descriptor. Class=- keeps only the handle.
  --package treats -o as the package root and writes src/gen/<os>.gen.ts or src/gen/<name> with --name (dispatch table inside), with no public entry. C, DLL and --callback use this layout automatically.
  --kind foreground|ui|gpu declares that the module needs the foreground, UI or GPU. A headless entry (background task) that reaches it is an error; without it the module runs headless.
  lith bindgen c <header> --library <shared library> --platform ios|macos|android|linux|windows --roots <name,…> [-o <package directory>] [-- <clang args…>]
      Projects external functions and global variables (zero-argument getters) from the Clang JSON AST; CF_RETURNS_RETAINED returns a handle with async release, or null.
      Writes src/gen/<platform>.gen.ts with the native requirements. Offline, a .json AST can be passed directly (it must come from clang --target of the target platform; it is not checked then).
      clang parses for the --platform platform; when it is not the host, --target is added by default (x86_64-pc-windows-msvc for windows) and host system headers are not read.
      If a header needs system headers of the target, pass --sysroot or -isysroot after --. A --target of your own after -- is allowed; one for another platform than --platform is an error.
  lith bindgen ir <declarations.json> --roots <name,…> [-o <output directory>] [--name <file.gen.ts>]
      Projects the reachable closure of the roots from lith bindgen declaration IR: <output directory>/<platform>.gen.ts with native requirements and runtime/ when vendored (Bincode-LE cursor, Transport seam and binding runtime)
      The output directory defaults to the current one.
  lith bindgen swift <interface> --platform ios|macos --roots <name,…> [--module <module>] [-o <output directory>] [--name <file.gen.ts>] [--swift-out <directory>]
      [--swift-source <.swift>]…: source of a Swift module of this package whose interface is given (the framework of that name is not linked).
      --callback module.function.parameter=capture-before-return|native-sync is repeatable: the former hard-links the URL synchronously (the receiver deletes it after use), the latter pre-binds the return value.
      Projects from a Swift textual interface (the .swiftinterface of a pure Swift framework, or the interface the Swift clang importer synthesizes for an @objc framework): a .gen.ts
      over objc of lith:ffi, and <swift-out>/<module>.gen.swift with the classes that it calls, which lith build compiles (swift-out defaults to <output directory>/swift). There is no runtime.
      A member that is async or on the main actor returns a promise, an AsyncSequence is an async iterable that close ends, and an error is an objc.ObjcError; for one of a type among the roots, <type>_from gives its value;
      declarations that cannot be projected are listed one by one. --module is needed when the interface has no -module-name header.
  lith bindgen objc <framework|header.h> --roots <class, protocol or C function,…> [--platform ios|macos] [--members <class or protocol>=<name,…>]… [--main <class>]… [-o <output directory>] [--name <file.gen.ts>] [-- <clang args…>]
      Writes only <file>.gen.ts, with a class for each class of Objective-C over objc of lith:ffi, and for a protocol an interface and a function that implements it, and a function for a C function: no Swift and no runtime.
      Clang reads the headers of the SDK that xcrun names. A class has the methods of the classes above it up to NSObject, and those of its categories. A name joins the parts of a selector:
      parser:foundCharacters: is parserFoundCharacters. Name the methods of a protocol with --members: each of them has to have a function, and a delegate without a method is not one with an
      empty one. --main: the class belongs to the main thread, so its members return promises.
  lith bindgen dbus <introspection.xml> --roots <class or interface name,…> [-o <output directory>] [--name <file.gen.ts>] [--members <class>=<member,…>]… [--timeouts]
      Projects from D-Bus Introspection XML to classes over dbus of lith:ffi: no Transport, no member table and no runtime.
      --timeouts adds an optional per-call timeout parameter to generated methods.
  lith bindgen android <.jar|.aar|.class> --roots <name,…> [--members <class>=<member,…>]… [--main <class>[=<member,…>]]… [--pool <class>[=<member,…>]]… [-o <output directory>] [--name <file.gen.ts>]
      Writes only <file>.gen.ts, with a class for each root over jni of lith:ffi: no Transport, no call table and no runtime. Kotlin metadata is not read.
      --members (repeatable) narrows a class to the listed method / field names (constructors are written <init>). Class names are internal, dotted or unique simple names.
      --main and --pool run calls of a class or listed methods on Android's main thread or the worker pool, returning promises.
  lith bindgen winmd <metadata.winmd> [<more.winmd> …] [--pointer-width 64] --roots <name,…> [--module <module>] [-o <package directory>]
      The functions of DLLs, by name or <namespace>.<type>.<method>, and the structs, enums and constants of Win32Metadata (Windows.Win32.winmd): src/gen/windows.gen.ts.
  lith bindgen winmd <metadata.winmd> [<more.winmd> …] --roots <class or interface,…> [--members <type>=<name,…>]… [--main <type>]… [--implement <interface>]… [-o <output directory>] [--name <file.gen.ts>]
      Writes only <file>.gen.ts, with a class for each root over winrt and wincom of lith:ffi. A class of COM is <class>=<interface>, or its name when the interface is I<name>. --main: it belongs to the thread
      with a message loop, and its members return promises. --implement: a function that makes an object with an interface of COM from functions of the program.`;

/** The Clang target of each platform when the command runs on another one. */
const CLANG_TARGETS: Readonly<Record<string, string>> = {
  ios: "arm64-apple-ios17.0", macos: "arm64-apple-macos14.0", android: "aarch64-linux-android29",
  linux: "x86_64-unknown-linux-gnu", windows: "x86_64-pc-windows-msvc",
};

/** The platform of a triple as Clang prints it (versions included: `arm64-apple-darwin25.5.0`). */
function clangPlatform(triple: string): string | undefined {
  if (/-ios[\d.]*(-simulator)?$/.test(triple)) return "ios";
  if (/-(macosx?|darwin)[\d.]*$/.test(triple)) return "macos";
  if (/-linux-android(eabi)?\d*$/.test(triple)) return "android";
  if (/-linux(-|$)/.test(triple)) return "linux";
  if (/-windows-(msvc|gnu)[\d.]*$/.test(triple)) return "windows";
  return undefined;
}

export interface BindgenHost {
  readonly run: (cmd: string, args: readonly string[]) => { status: number; stdout: string; stderr: string };
  readonly exists: (path: string) => boolean;
  readonly readFile: (path: string) => Uint8Array;
  readonly writeFile: (path: string, data: Uint8Array | string) => void;
  readonly mkdirp: (path: string) => void;
  readonly join: (...parts: string[]) => string;
  resolvePath(path: string): string;
  stdout(text: string): void;
  /** The toolchain's compiler sources (CliHost.compilerSrc): where the runtime files are copied from. */
  readonly compilerSrc: string;
}

export class BindgenUsageError extends Error {}

const decode = (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

/** Runs `lith bindgen <argv…>` (argv without "bindgen"); returns the exit code. */
export function runBindgen(host: BindgenHost, argv: readonly string[]): number {
  if (argv.length === 0 || argv.includes("--help")) {
    host.stdout(BINDGEN_USAGE + "\n");
    return argv.length === 0 ? 2 : 0;
  }
  const frontend = argv[0];
  if (frontend !== "c" && frontend !== "objc" && frontend !== "ir" && frontend !== "swift" && frontend !== "dbus" && frontend !== "android" && frontend !== "winmd")
    throw new BindgenUsageError(`bindgen: unknown declaration source "${frontend}" (available: c, objc, ir, swift, dbus, android, winmd)`);
  let input: string | undefined;
  const more: string[] = [];
  let roots: string[] | undefined;
  let out = ".";
  let name: string | undefined, platform: string | undefined, module: string | undefined;
  let nativeOut: string | undefined;
  const swiftSources: string[] = [];
  const mains: string[] = [];
  const implemented: string[] = [];
  const pools: string[] = [];
  const policies = new Map<string, string>();
  let batch = true;
  const projected = new Map<string, Set<string>>();
  let packageMode = false;
  let timeouts = false;
  let library: string | undefined;
  let clangArgs: readonly string[] = [];
  const members = new Map<string, Set<string>>();
  let vendor: boolean | undefined;
  let kind: NativeKind | undefined;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("-")) throw new BindgenUsageError(`bindgen: ${a} needs a value`);
      return v;
    };
    if (a === "--roots") roots = value().split(",").map(s => s.trim()).filter(s => s !== "");
    else if (a === "-o") out = value();
    else if (a === "--name") name = value();
    else if (a === "--vendor-runtime" || a === "--shared-runtime") vendor = a === "--vendor-runtime";
    else if (a === "--no-batch") batch = false;
    else if (a === "--package") packageMode = true;
    else if (a === "--kind") {
      const v = value();
      kind = NATIVE_KINDS.find(k => k === v);
      if (kind === undefined) throw new BindgenUsageError(`bindgen: --kind must be one of ${NATIVE_KINDS.join(", ")}: ${v}`);
    }
    else if (frontend === "winmd" && a === "--pointer-width") {
      if (value() !== "64") throw new BindgenUsageError("bindgen: --pointer-width 64: only 64-bit Windows is supported");
    }
    else if (frontend === "swift" && a === "--callback") {
      packageMode = true;
      const modes = ["capture-before-return", "native-sync"];
      const pair = value().split("=");
      if (pair.length !== 2 || !pair[0] || policies.has(pair[0]) || !modes.includes(pair[1]!))
        throw new BindgenUsageError("bindgen: --callback needs a unique parameter=mode");
      policies.set(pair[0], pair[1]!);
    }
    else if (frontend === "c" && a === "--library") library = value();
    else if ((frontend === "c" || frontend === "objc") && a === "--") { clangArgs = argv.slice(i + 1); break; }
    else if ((frontend === "swift" || frontend === "c" || frontend === "objc") && a === "--platform") platform = value();
    else if ((frontend === "swift" || frontend === "c" || frontend === "winmd") && a === "--module") module = value();
    else if (frontend === "dbus" && a === "--timeouts") timeouts = true;
    else if ((frontend === "android" || frontend === "winmd" || frontend === "dbus" || frontend === "swift" || frontend === "objc") && (a === "--members" || a === "--members-file")) {
      const source = value();
      const selectors = a === "--members" ? [source] : decode(host.readFile(host.resolvePath(source))).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      if (!selectors.length) throw new BindgenUsageError("empty --members-file");
      for (const selector of selectors) {
        const [cls, list, ...rest] = selector.split("=");
        const target = frontend === "android" ? members : projected;
        const names = (list ?? "").split(",").map(n => n.trim()).filter(n => n !== "");
        if (!cls || rest.length > 0 || names.length === 0 || target.has(cls)) throw new BindgenUsageError("bindgen: --members needs <class>=<member,…>, once per class");
        target.set(cls, new Set(names.length === 1 && names[0] === "-" ? [] : names));
      }
    }
    else if (frontend === "swift" && a === "--swift-out") nativeOut = value();
    else if (frontend === "swift" && a === "--swift-source") swiftSources.push(value());
    else if (frontend === "winmd" && a === "--implement") implemented.push(value());
    else if ((frontend === "objc" || frontend === "winmd" || frontend === "android") && a === "--main") mains.push(value());
    else if (frontend === "android" && a === "--pool") pools.push(value());
    else if (a.startsWith("-")) throw new BindgenUsageError(`bindgen: unknown option ${a}`);
    else if (input === undefined) input = a;
    else if (frontend === "winmd") more.push(a);
    else throw new BindgenUsageError("bindgen: give only one declaration file");
  }
  if (input === undefined) throw new BindgenUsageError(`bindgen ${frontend}: missing declaration file`);
  if (roots === undefined) throw new BindgenUsageError(`bindgen ${frontend}: missing --roots (only the reachable closure of the named roots is projected)`);
  if (frontend === "swift" && platform !== "ios" && platform !== "macos") throw new BindgenUsageError("bindgen swift: --platform ios or --platform macos");
  if (frontend === "objc") {
    if (kind !== undefined) throw new BindgenUsageError("bindgen objc: --kind is not supported");
    const named = roots;
    return bindObjc(host, input, platform ?? "macos", clangArgs, framework => writeClasses(host, "objc", out, packageMode, name ?? `${platform ?? "macos"}.gen.ts`, () => emitObjcClasses(framework.headers, framework.name, named, projected, new Set(mains))));
  }
  const path = host.resolvePath(input);
  if (!host.exists(path)) throw new BindgenUsageError(`bindgen: declaration file does not exist: ${path}`);
  if (frontend === "c") {
    if (!library || !platform || !Object.hasOwn(CLANG_TARGETS, platform) || name)
      throw new BindgenUsageError("bindgen c: specify --library and --platform, without --name");
    let defaults: string[] = [];
    const clang = (...args: string[]): string => {
      const r = host.run("clang", ["-x", "c", ...defaults, ...clangArgs, ...args, path]);
      if (r.status !== 0) throw new IrError("bindgen c: clang: " + r.stderr);
      return r.stdout;
    };
    const saved = path.endsWith(".json");
    // `long`, typedefs and the header's own #if follow Clang's target, so it must be the platform the module is for.
    const target = (): string => clang("-print-target-triple").trim();
    if (!saved && clangPlatform(target()) !== platform) {
      const suggested = `--target=${CLANG_TARGETS[platform]}`;
      // Before the user's arguments: their target wins. Without a sysroot Clang would go on to read this machine's headers, so only
      // its own stay (-nostdlibinc says that too, but a wrapped Clang, Nix's for one, still adds the machine's libc then).
      defaults = [suggested, ...(clangArgs.some(a => /^(--sysroot|-isysroot)/.test(a)) ? []
        : ["-nostdinc", "-isystem", host.join(clang("-print-resource-dir").trim(), "include")])];
      const chosen = target();
      if (clangPlatform(chosen) !== platform)
        throw new BindgenUsageError(`bindgen c: clang targets ${chosen}, not --platform ${platform}; pass a target of the platform after --, for example: -- ${suggested}`);
    }
    // The generated calls and reads assume 64-bit little-endian pointers and the platform's `long`. A saved AST does not say: it is
    // taken to be of such a target.
    let macros: string | undefined;
    const defines = (name: string, value = ""): boolean => new RegExp(`^#define ${name}\\b\\s*${value}`, "m").test(macros ??= clang("-dM", "-E"));
    if (!saved && !(defines("__SIZEOF_POINTER__", "8$") && defines("__SIZEOF_LONG__", platform === "windows" ? "4$" : "8$") && defines("__BYTE_ORDER__", "__ORDER_LITTLE_ENDIAN__$")))
      throw new BindgenUsageError(`bindgen c: ${target()} is not a 64-bit little-endian target of ${platform}`);
    const json = saved ? decode(host.readFile(path)) : clang("-Xclang", "-ast-dump=json", "-fsyntax-only");
    // JSON spells both Char_U and Char_S as "char". Ask the same Clang target only if a root needs it.
    const charAbi = (): "int8" | "uint8" => {
      if (saved) throw new IrError("bindgen c: plain char needs the original header and Clang target");
      return defines("__CHAR_UNSIGNED__") ? "uint8" : "int8";
    };
    let ast: unknown;
    try { ast = JSON.parse(json); } catch { throw new IrError("bindgen c: invalid Clang JSON AST"); }
    return writeExports(host, out, platform, module ?? platform, lowerC(ast, roots, library, platform, charAbi), kind);
  }
  const parseInput = <T>(file: string, parse: () => T): T => {
    try { return parse(); } catch (e) {
      if (e instanceof WinmdFormatError || e instanceof JvmFormatError || e instanceof SwiftSyntaxError || e instanceof DBusXmlError || e instanceof SyntaxError)
        throw new IrError(`${file}: ${e.message}`);
      throw e;
    }
  };
  let projection: { doc: unknown; skipped: readonly string[] };
  if (frontend === "winmd") {
    const files: Winmd[] = [];
    for (const f of [input, ...more]) {
      const p = host.resolvePath(f);
      if (!host.exists(p)) throw new BindgenUsageError(`bindgen: declaration file does not exist: ${p}`);
      files.push(parseInput(p, () => readWinmd(host.readFile(p))));
    }
    const named = roots;
    return parseInput(path, () => {
      const { symbols, rest } = lowerImports(files, named), data = lowerData(files, rest), plain = symbols.length + data.decls.length > 0;
      if (plain && data.rest.length > 0) throw new IrError(`bindgen winmd: no function of a DLL, struct or constant: ${data.rest.join(", ")} (give classes and interfaces in a call of their own: they go to another file)`);
      if (plain ? name !== undefined || projected.size + mains.length + implemented.length > 0 : kind !== undefined || module !== undefined)
        throw new BindgenUsageError(plain ? "bindgen winmd: --name, --members, --main and --implement are for classes and interfaces" : "bindgen winmd: --kind and --module are for functions of DLLs, structs and constants");
      return plain ? writeExports(host, out, "windows", module ?? "win32", symbols, kind, data.decls)
        : writeClasses(host, "winmd", out, packageMode, name ?? "windows.gen.ts", () => emitWindowsClasses(files, named, projected, mains, implemented));
    });
  } else if (frontend === "ir") {
    projection = { doc: parseInput(path, () => JSON.parse(decode(host.readFile(path)))), skipped: [] };
  } else if (frontend === "android") {
    if (kind !== undefined) throw new BindgenUsageError("bindgen android: --kind is not supported");
    const classes = parseInput(path, () => readClasses(host.readFile(path), path));
    const names = roots.map(r => findClass(classes, r, `--roots ${r}`).name), narrowed = narrowMembers(classes, members);
    const threads = resolveJavaThreads(narrowed, mains, pools);
    return writeClasses(host, "android", out, packageMode, name ?? "android.gen.ts", () => emitJavaClasses(narrowed, names.map(n => narrowed.find(c => c.name === n)!), threads));
  } else if (frontend === "swift") {
    const primary = parseInput(path, () => parseSwiftInterface(decode(host.readFile(path))));
    if (!batch || vendor !== undefined) throw new BindgenUsageError("bindgen swift: the output has no batch and no runtime, so neither --no-batch, --shared-runtime nor --vendor-runtime");
    return writeSwift(host, lowerSwift(primary, platform as ApplePlatform, module, policies), roots, projected, { out, packageMode, name, swiftOut: nativeOut, sources: swiftSources, kind });
  } else {
    if (kind !== undefined) throw new BindgenUsageError("bindgen dbus: --kind is not supported");
    const interfaces = parseInput(path, () => parseIntrospection(decode(host.readFile(path))));
    const named = roots;
    return parseInput(path, () => writeClasses(host, "dbus", out, packageMode, name ?? "linux.gen.ts", () => emitDBusClasses(chosen(interfaces, named), projected, timeouts)));
  }
  const { skipped } = projection;
  const ir = selectMembers(parseIr(projection.doc), projected);
  const closure = reachable(ir, roots);
  const file = genName(name ?? `${ir.platform}.gen.ts`);
  const dir = host.resolvePath(out);
  const gen = packageMode ? host.join(dir, "src", "gen") : dir;
  const runtime = host.join(gen, "runtime");
  // Only use the workspace runtime when the output belongs to a package that declares it.
  // Standalone SDK probes and package scaffolds remain self-contained.
  const shared = vendor === undefined ? declaresRuntime(host, dir) : !vendor;
  let code = emitTs(closure, roots, shared, batch);
  const requires: Record<string, readonly string[]> = { ...closure.requires };
  const decls = closure.decls.map(d => d.name);
  // A type an emitter refuses must leave the whole earlier binding intact.
  const output: Array<() => void> = [];
  const write = (path: string, data: Uint8Array | string): void => { output.push(() => host.writeFile(path, data)); };
  const mkdirp = (path: string): void => { output.push(() => host.mkdirp(path)); };
  const say = (text: string): void => { output.push(() => host.stdout(text)); };
  mkdirp(shared ? gen : runtime);
  if (!shared) for (const f of RUNTIME_FILES) write(host.join(runtime, f), vendoredRuntime(decode(host.readFile(host.join(host.compilerSrc, "bindgen", f)))));
  if (packageMode) {
    // A projected class can own a name that the runtime also exports.
    const helpers = ["Lease", "Source", "Feed"].filter(name => !decls.includes(name));
    if (helpers.length) code += `export type { ${helpers.join(", ")} } from "${shared ? "@typelith/bindgen-runtime" : "./runtime/transport.js"}";\n`;
  }
  code += emitNative(ir.platform, ir.module, kind, requires, shared);
  write(host.join(gen, file), code);
  say(`${host.join(gen, file)} (${closure.decls.length} declarations)\n`);
  for (const s of skipped) say(`  not projected: ${s}\n`);
  for (const step of output) step();
  return 0;
}

/** Calls `write` with the headers of a framework, or with one header, which Clang reads as often as it is asked. */
function bindObjc(host: BindgenHost, input: string, platform: string, clangArgs: readonly string[], write: (framework: { name: string; headers: Headers }) => number): number {
  if (platform !== "macos" && platform !== "ios") throw new BindgenUsageError("bindgen objc: --platform ios or --platform macos");
  const run = (cmd: string, args: readonly string[]): string => {
    const r = host.run(cmd, args);
    if (r.status !== 0) throw new IrError(`bindgen objc: ${cmd}: ${r.stderr}`);
    return r.stdout;
  };
  const own = clangArgs.some(a => /^(--sysroot|-isysroot)/.test(a)), sdk = own ? undefined : run("xcrun", ["--sdk", platform === "ios" ? "iphoneos" : "macosx", "--show-sdk-path"]).trim();
  const isHeader = input.endsWith(".h");
  if (!isHeader && sdk === undefined) throw new BindgenUsageError("bindgen objc: give the path of the header together with a sysroot");
  const header = isHeader ? host.resolvePath(input) : host.join(sdk!, "System", "Library", "Frameworks", `${input}.framework`, "Headers", `${input}.h`);
  if (!host.exists(header)) throw new BindgenUsageError(`bindgen: declaration file does not exist: ${header}`);
  const common = ["-fobjc-arc", `--target=${CLANG_TARGETS[platform]!}`, ...sdk === undefined ? [] : ["-isysroot", sdk], ...clangArgs];
  // Preprocess once: Clang wraps attributes like API_UNAVAILABLE in a MacroQualifiedType that hides _Nullable from qualType.
  // Clang's -E eats `_Pragma("clang arc_cf_code_audited ...")`, so preserve CF_IMPLICIT_BRIDGING_{ENABLED,DISABLED} across -E.
  const preprocessed = run("clang", [
    "-x", "objective-c", ...common, "-E",
    "-DCF_IMPLICIT_BRIDGING_ENABLED=__LITH_CF_AUDIT_BEGIN__",
    "-DCF_IMPLICIT_BRIDGING_DISABLED=__LITH_CF_AUDIT_END__",
    header,
  ]).replaceAll("__LITH_CF_AUDIT_BEGIN__", "\n#pragma clang arc_cf_code_audited begin\n")
    .replaceAll("__LITH_CF_AUDIT_END__", "\n#pragma clang arc_cf_code_audited end\n");
  const mi = run("mktemp", ["-t", "lith-objc"]).trim();
  host.writeFile(mi, preprocessed);
  const args = ["-x", "objective-c-cpp-output", "-Wno-unused-command-line-argument", ...common];
  const known = new Map<string, readonly ObjcNode[]>();
  const categories = categoriesOf(preprocessed);
  try {
    // a header of one's own is of a library that the program links or loads itself
    return write({ name: isHeader ? /([^/]+)\.framework\/Headers\//.exec(header)?.[1] ?? "" : input, headers: {
      declarations(name) {
        const found = known.get(name) ?? parseDeclarations(run("clang", [...args, "-fsyntax-only", "-Xclang", "-ast-dump=json", "-Xclang", `-ast-dump-filter=${name}`, mi]));
        known.set(name, found);
        return found;
      },
      categories(of) { return categories.get(of) ?? []; },
    } });
  } finally {
    host.run("rm", ["-f", mi]);
  }
}

/** The one file of direct FFI bindings. */
function writeClasses(host: BindgenHost, source: string, out: string, packageMode: boolean, name: string, emit: () => DBusClasses | JavaClasses | ObjcClasses | WindowsClasses): number {
  let classes: DBusClasses | JavaClasses | ObjcClasses | WindowsClasses;
  try { classes = emit(); } catch (e) { throw e instanceof Unsupported ? new IrError(`bindgen ${source}: ${e.message}`) : e; }
  const dir = host.resolvePath(out), gen = packageMode ? host.join(dir, "src", "gen") : dir, file = host.join(gen, name);
  host.mkdirp(gen);
  host.writeFile(file, classes.code);
  host.stdout(`${file} (${classes.count} classes)\n` + classes.skipped.map(s => `  not projected: ${s}\n`).join(""));
  return 0;
}

interface SwiftOutput { readonly out: string; readonly packageMode: boolean; readonly name: string | undefined; readonly swiftOut: string | undefined; readonly sources: readonly string[]; readonly kind: NativeKind | undefined }
/** Both halves of `bindgen swift`. Everything is made before anything is written, so a type that is refused leaves the earlier files as they are. */
function writeSwift(host: BindgenHost, lowered: Lowered, roots: readonly string[], members: ReadonlyMap<string, ReadonlySet<string>>, to: SwiftOutput): number {
  const ir = selectMembers(parseIr(lowered.doc), members), closure = reachable(ir, roots), file = genName(to.name ?? `${ir.platform}.gen.ts`);
  const dir = host.resolvePath(to.out), gen = to.packageMode ? host.join(dir, "src", "gen") : dir, swiftDir = host.resolvePath(to.swiftOut ?? host.join(dir, "swift")), swiftFile = host.join(swiftDir, `${ir.module}.gen.swift`);
  const { swift, ts } = emitSwift(closure, roots, file), requires: Record<string, readonly string[]> = { ...closure.requires, swiftSources: [relativeTo(gen, swiftFile)] };
  if (to.sources.length > 0) {
    // code of the package's own: a module to compile, not a framework to link
    requires.swiftModules = to.sources.map(f => relativeTo(gen, host.resolvePath(f)));
    delete requires.frameworks;
  }
  for (const [path, text] of [[swiftFile, swift], [host.join(gen, file), ts + emitNative(ir.platform, ir.module, to.kind, requires)]] as const) {
    host.mkdirp(path === swiftFile ? swiftDir : gen);
    host.writeFile(path, text);
    host.stdout(path + "\n");
  }
  for (const s of lowered.skipped) host.stdout(`  not projected: ${s}\n`);
  return 0;
}
function genName(file: string): string {
  if (!/^[A-Za-z0-9_.-]+\.gen\.ts$/.test(file)) throw new BindgenUsageError(`bindgen: --name must be a <name>.gen.ts file name: ${file}`);
  return file;
}

/** `file` as seen from the directory `from`, with forward slashes. */
function relativeTo(from: string, file: string): string {
  const a = from.split(/[\\/]/).filter(Boolean), b = file.split(/[\\/]/).filter(Boolean);
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return [...a.slice(n).map(() => ".."), ...b.slice(n)].join("/");
}

function writeExports(host: BindgenHost, out: string, platform: string, module: string, decls: SymbolDecl[], kind: NativeKind | undefined, data: readonly DataDecl[] = []): number {
  const scope = new ScopeNamer(), code = "// SPDX-License-Identifier: MIT\n// Generated by `lith bindgen`. Do not edit: re-run lith bindgen.\n" + emitExports(decls, scope) + emitData(data, scope);
  const dir = host.resolvePath(out);
  const file = "src/gen/" + platform + ".gen.ts";
  host.mkdirp(host.join(dir, "src", "gen"));
  host.writeFile(host.join(dir, file), code + emitNative(platform, module, kind, {}));
  host.stdout(host.join(dir, file) + "\n");
  return 0;
}

/** Whether the package the output belongs to (the nearest package.json at or above `dir`) declares the shared runtime. */
function declaresRuntime(host: BindgenHost, dir: string): boolean {
  for (let root = dir; ; root = host.join(root, "..")) {
    const manifest = host.join(root, "package.json");
    if (host.exists(manifest)) return decode(host.readFile(manifest)).includes('"@typelith/bindgen-runtime"');
    // the top: `/` is its own parent, and a relative path only grows once it has climbed past `.`
    const up = host.join(root, "..");
    if (up === root || up.length > root.length) return false;
  }
}

function findClass(classes: readonly ClassFile[], spec: string, option: string): ClassFile {
  const hits = matchingClasses(classes, spec);
  if (hits.length !== 1) throw new BindgenUsageError(`bindgen: ${option}: ${hits.length === 0 ? "the input has no such class" : "more than one class has this name; write the full name"}`);
  return hits[0]!;
}

/** `--members`: shrinks the named classes to the listed method / field names; a class or name that does not exist is an error. */
function narrowMembers(classes: readonly ClassFile[], members: ReadonlyMap<string, ReadonlySet<string>>): readonly ClassFile[] {
  if (members.size === 0) return classes;
  const kept = new Map<ClassFile, ReadonlySet<string>>();
  for (const [spec, names] of members) {
    const cf = findClass(classes, spec, `--members ${spec}`);
    for (const n of names) {
      if (!cf.methods.some(m => m.name === n || m.name + m.desc === n) && !cf.fields.some(f => f.name === n)) throw new BindgenUsageError(`bindgen: --members ${spec}: no member ${n}`);
    }
    kept.set(cf, names);
  }
  return classes.map(c => {
    const names = kept.get(c);
    return names === undefined ? c : { ...c, methods: c.methods.filter(m => names.has(m.name) || names.has(m.name + m.desc)), fields: c.fields.filter(f => names.has(f.name)) };
  });
}

/** `--main` / `--pool`: whole class or `<class>=<member,…>` for `android`. */
function resolveJavaThreads(classes: readonly ClassFile[], mains: readonly string[], pools: readonly string[]): JavaThreads {
  const byClass = new Map<string, JavaThread>(), byMember = new Map<string, JavaThread>();
  const add = (specs: readonly string[], thread: JavaThread): void => {
    const flag = `--${thread}`;
    for (const spec of specs) {
      const [cls, list, ...rest] = spec.split("=");
      if (!cls || rest.length > 0) throw new BindgenUsageError(`bindgen: ${flag} needs <class>[=<member,…>]`);
      const cf = findClass(classes, cls, `${flag} ${spec}`);
      if (list === undefined) {
        if (byClass.has(cf.name) && byClass.get(cf.name) !== thread) throw new BindgenUsageError(`bindgen: ${flag} ${spec}: conflicts with another thread for ${cls}`);
        byClass.set(cf.name, thread);
      } else {
        const names = list.split(",").map(n => n.trim()).filter(n => n !== "");
        if (names.length === 0) throw new BindgenUsageError(`bindgen: ${flag} ${spec}: missing member names`);
        for (const n of names) {
          if (!cf.methods.some(m => m.name === n || m.name + m.desc === n)) throw new BindgenUsageError(`bindgen: ${flag} ${spec}: no method ${n}`);
          const key = `${cf.name}.${n}`;
          if (byMember.has(key) && byMember.get(key) !== thread) throw new BindgenUsageError(`bindgen: ${flag} ${spec}: conflicts with another thread for ${n}`);
          byMember.set(key, thread);
        }
      }
    }
  };
  add(mains, "main");
  add(pools, "pool");
  return { classes: byClass, members: byMember };
}

/** Keep names assigned by the backend, including overloads and COM slots. */
export function selectMembers(ir: Ir, filters: ReadonlyMap<string, ReadonlySet<string>>): Ir {
  if (!filters.size) return ir;
  for (const [cls, names] of filters) {
    const d = ir.decls.find(d => d.name === cls);
    if (d?.kind !== "class" && d?.kind !== "enum") throw new BindgenUsageError("unknown --members class " + cls);
    for (const n of names) if (!d.methods.some(m => m.name === n))
      throw new BindgenUsageError("unknown --members method " + cls + "." + n);
    if (d.kind === "class" && d.cursor && !names.has("next")) throw new BindgenUsageError("cursor requires next");
  }
  return { ...ir, decls: ir.decls.map(d => {
    if (d.kind !== "class" && d.kind !== "enum") return d;
    const names = filters.get(d.name), methods = names ? d.methods.filter(m => names.has(m.name)) : d.methods;
    return { ...d, methods };
  }) };
}

/** C and DLL projections have no binding runtime. Their library names are already arguments of DynamicLibrary. */
export function emitNative(platform: string, module: string, kind: NativeKind | undefined, requires: Readonly<Record<string, readonly string[]>>, shared?: boolean): string {
  const from = shared ? "@typelith/bindgen-runtime" : "./runtime/binding.js";
  const type = shared === undefined ? '{ platform: string; module: string; kind?: "foreground" | "ui" | "gpu"; "lith:requirements": Record<string, string[]> }' : "$NativeBinding";
  const lines = shared === undefined ? [] : [`import type { NativeBinding as $NativeBinding } from "${from}";`];
  const fields = [`platform: ${JSON.stringify(platform)}`, `module: ${JSON.stringify(module)}`];
  if (kind) fields.push(`kind: "${kind}"`);
  lines.push(`const $native: ${type} = {`, ...fields.map(f => "  " + f + ","), '  "lith:requirements": {');
  for (const key of Object.keys(requires)) {
    const values = requires[key]!, name = JSON.stringify(key);
    if (values.length <= 1) lines.push(`    ${name}: ${JSON.stringify(values)},`);
    else lines.push(`    ${name}: [`, ...values.map(v => "      " + JSON.stringify(v) + ","), "    ],");
  }
  lines.push("  },", "};", "");
  return lines.join("\n");
}

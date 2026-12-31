// Target facts shared by the archive producer, driver and ABI lowering.
// Describing a triple does not authorize a cross build (cli.targetOf).
import type { CliHost } from "../cli-host.ts";
import type { DriverHost } from "../host.ts";
import type { TargetOs } from "../../util/target.ts";

/** The two distribution targets shared by the driver and the archive builder. */
export function linuxGnu(triple: string) {
  if (triple === "x86_64-unknown-linux-gnu") return { name: "x86_64", interpreter: "/lib64/ld-linux-x86-64.so.2" };
  if (triple === "aarch64-unknown-linux-gnu") return { name: "aarch64", interpreter: "/lib/ld-linux-aarch64.so.1" };
  return undefined;
}

export function linuxMusl(triple: string) {
  if (triple === "x86_64-unknown-linux-musl") return { name: "x86_64" };
  if (triple === "aarch64-unknown-linux-musl") return { name: "aarch64" };
  return undefined;
}

export function linuxMuslSysroot(host: Pick<DriverHost, "env" | "exists" | "join">, triple: string, dir: string | undefined) {
  const { name } = linuxMusl(triple)!;
  const key = "LITH_LINUX_MUSL_SYSROOT_" + name.toUpperCase();
  const root = host.env(key) || (dir && host.join(dir, "sysroot"));
  const path = root || "$LITH_HOME/lib/lith/" + triple + "/sysroot";
  const libc = host.join(path, "usr", "lib", "libc.a");
  if (!root || !host.exists(libc)) throw new Error(`missing Linux musl sysroot (${triple}); looked at ${key} and ${libc}`);
  return { path };
}

export function linuxSysroot(host: Pick<DriverHost, "env" | "exists" | "join" | "readFile">, triple: string,
  dir: string | undefined) {
  const { name, interpreter } = linuxGnu(triple)!;
  const key = "LITH_LINUX_SYSROOT_" + name.toUpperCase();
  const given = host.env(key);
  const root = given || (dir && host.join(dir, "sysroot"));
  const path = root || "$LITH_HOME/lib/lith/" + triple + "/sysroot";
  const fix = `Run node tools/build/linux-sysroot.mjs ${name} "${path}"`;
  const header = host.join(path, "usr/include/features.h");
  for (const file of [header, host.join(path, interpreter.slice(1))]) {
    if (!root || !host.exists(file)) throw new Error(`missing Linux sysroot (${triple}); looked at ${key} and ${file}. ${fix}`);
  }
  const text = new TextDecoder().decode(host.readFile(header));
  const major = /^#\s*define\s+__GLIBC__\s+(\d+)/m.exec(text)?.[1];
  const minor = /^#\s*define\s+__GLIBC_MINOR__\s+(\d+)/m.exec(text)?.[1];
  if (major !== "2" || minor === undefined || Number(minor) > 31)
    throw new Error(`${header} needs glibc 2.31 or older, found ${major}.${minor}. ${fix}`);
  return { path, glibc: major + "." + minor };
}

/**
 * The clang that links: that of LITH_LLVM, or else that of the prefix. `foreign`: for a system with files of its own. The clang of
 * a distribution may be a wrapper that adds the paths of this system, so there the prefix's `clang-unwrapped` stands in for the same clang.
 */
export function clangOf(host: Pick<CliHost, "env" | "exists" | "join" | "platform" | "frontendFs">, prefix: string, foreign = false): string {
  const name = host.platform === "win32" ? "clang.exe" : "clang", bin = host.env("LITH_LLVM");
  const own = host.join(prefix, "bin", name), bare = host.join(prefix, "bin", "clang-unwrapped");
  const clang = bin ? host.join(bin, name) : own;
  if (!foreign) return clang;
  if (host.exists(bare) && (clang === own || (host.exists(clang) && host.frontendFs.realpath(clang) === host.frontendFs.realpath(own)))) return bare;
  if (!host.exists(clang)) throw new Error(`Linux clang not found (${clang}); set LITH_LLVM or run node tools/lith-native.mjs prefix`);
  return clang;
}

export type ObjectFormat = "macho" | "elf" | "coff";

export function manifestSection(format: ObjectFormat): string {
  return format === "coff" ? ".lith_m" : format === "macho" ? "__manifest" : ".lith_manifest";
}

export function manifestOS(platform: string): string {
  return platform === "darwin" ? "macos" : platform === "win32" ? "windows" : platform;
}

export function objectTarget(triple: string) {
  const [cpu, vendor, system, abi] = triple.split("-");
  const arch = cpu === "arm64" || cpu === "aarch64" ? "arm64" : cpu === "x86_64" ? "x64" : undefined;
  // Bare-metal Arm has an object ABI but no hosted runtime or system libraries.
  const arm32 = cpu !== undefined && /^(arm|thumb)(eb)?(v[0-9].*)?$/.test(cpu);
  let os: TargetOs | "none";
  if (vendor === "apple" && system?.startsWith("ios")) os = "ios";
  else if (vendor === "apple" && (system?.startsWith("darwin") || system?.startsWith("macos"))) os = "macos";
  else if (system === "windows" || system === "mingw32") os = "windows";
  else if (system?.startsWith("android") || abi?.startsWith("android")) os = "android";
  else if (system === "linux" || vendor === "linux") os = "linux";
  else if (arm32 && (vendor === "none" || system === "none")) os = "none";
  else throw new Error("unsupported target " + triple);
  if (!arch && !arm32) throw new Error("unsupported architecture " + triple);
  const format: ObjectFormat = os === "ios" || os === "macos" ? "macho" : os === "windows" ? "coff" : "elf";
  return { os, arch, abi, format, arm32 };
}

export function readOnlyDataSection(triple: string, kind: "intl" | "assets") {
  const { format, arm32 } = objectTarget(triple);
  const assets = kind === "assets";
  const elfName = assets ? ".rodata.lith_assets" : ".rodata.lith_intl_data";
  // In 32-bit Arm assembly @ starts a comment. .p2align always takes log2(bytes).
  const section = format === "macho" ? (assets ? "__DATA_CONST,__lith_assets,regular" : "__TEXT,__const")
    : format === "coff" ? (assets ? '.rdata$lith_assets,"dr"' : '.rdata,"dr"')
    : elfName + ',"a",' + (arm32 ? "%progbits" : "@progbits");
  return {
    format, elfName, prefix: format === "macho" ? "_" : "", local: format === "macho" ? "L" : ".L",
    start: (assets ? ".section " : ".pushsection ") + section,
    align: assets ? ".balign 16" : ".p2align 3", end: assets ? "" : ".popsection",
  };
}

export function targetDescription(triple: string) {
  const { os, arch, abi, format } = objectTarget(triple);
  if (os === "none") throw new Error("unsupported target " + triple);
  if (!arch) throw new Error("unsupported architecture " + triple);
  const simulator = os === "ios" && (abi === "sim" || abi === "simulator" || arch === "x64");
  const platform = os === "macos" ? "darwin" : os;
  const systemLibs = os === "macos"
    ? ["-lc++", "-framework", "CoreFoundation", "-framework", "Security", "-framework", "SystemConfiguration"]
    : os === "linux" ? (abi === "musl" ? [] : ["-lpthread", "-ldl", "-lm"])
    : os === "windows" ? ["-lbcrypt", "-ladvapi32", "-lkernel32", "-lntdll", "-luserenv", "-lws2_32", "-ldbghelp"] : [];
  return { os, platform, arch, simulator, format, systemLibs };
}

/** What a program on Linux is linked with that belongs to the system, not to the toolchain: a file of each package, and its names. */
const SYSTEM_LINK_FILES = [
  { file: "Scrt1.o", packages: "libc6-dev (Debian, Ubuntu) or glibc-devel (Fedora)" },
  { file: "libgcc.a", packages: "libgcc-<version>-dev (Debian, Ubuntu) or gcc (Fedora)" },
];

/** The packages that a link on this Linux lacks; `print`: what clang prints for an argument. */
export async function missingLinkPackages(print: (arg: string) => Promise<string>): Promise<string[]> {
  const missing: string[] = [];
  // clang answers with the name alone when it finds no such file
  for (const { file, packages } of SYSTEM_LINK_FILES) if ((await print("-print-file-name=" + file)).trim() === file) missing.push(packages);
  return missing;
}

export const missingLinkMessage = (missing: readonly string[]): string =>
  `A program on Linux is linked with the C library's development files, which this system lacks. Install ${missing.join(", and ")}`;

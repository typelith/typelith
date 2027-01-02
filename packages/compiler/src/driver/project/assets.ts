// Native static imports. The assembler reads payloads directly from disk.
// Every offset is section-relative so the loader never relocates asset pages.
import { readOnlyDataSection } from "../toolchain/toolchain.ts";
import type { CliHost } from "../cli-host.ts";
import type { Toolchain } from "./prefix.ts";
import { isPathUnderDir, posixBasename, posixDirname, posixNormalize } from "../../fe/spec/module-keys.ts";
import { nearestPackageDir } from "./lith-config.ts";

interface Variant {
  readonly path: string;
  readonly density: number;
  readonly dark: boolean;
}

function candidates(path: string): Variant[] {
  const sep = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  const dot = path.lastIndexOf(".");
  const hasExt = dot > sep + 1 && dot < path.length - 1;
  const stem = hasExt ? path.slice(0, dot) : path;
  const ext = hasExt ? path.slice(dot) : "";
  const out: Variant[] = [];
  for (const dark of [false, true]) {
    for (const density of [1, 2, 3]) {
      const scale = density === 1 ? "" : "@" + density + "x";
      out.push({ path: stem + (dark ? ".dark" : "") + scale + ext, density, dark });
      if (dark && scale) out.push({ path: stem + scale + ".dark" + ext, density, dark });
    }
  }
  return out;
}

export function assetPaths(assets?: ReadonlyMap<string, string>): string[] {
  const paths: string[] = [];
  if (assets) for (const path of assets.values()) for (const item of candidates(path)) paths.push(item.path);
  return paths;
}

function quoted(path: string): string {
  if (/[\x00-\x1f]/.test(path)) throw new Error("Unsupported control character in asset path");
  return '"' + path.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

export async function assetObjects(host: CliHost, tc: Toolchain, dir: string, assets: ReadonlyMap<string, string> | undefined, dev: boolean, root: string): Promise<string[]> {
  if (!assets?.size) return [];
  const section = readOnlyDataSection(tc.triple, "assets");
  const symbol = section.prefix + "__lith_assets_table";
  const rows: string[] = [];
  const data: string[] = [];
  const dirs = new Map<string, Set<string>>();
  const entries = (dir: string, asset: string): Set<string> => {
    let names = dirs.get(dir);
    if (names === undefined) {
      try {
        names = new Set(host.assetDirectory(dir));
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code !== "EACCES" && code !== "EPERM") throw error;
        throw new Error(`Cannot verify the case of asset '${asset}' because the compiler cannot list '${dir}'. Grant read permission on that directory (${code}).`, { cause: error });
      }
      dirs.set(dir, names);
    }
    return names;
  };
  for (const uri of [...assets.keys()].sort()) {
    const path = posixNormalize(assets.get(uri)!);
    // A parent above the project or package may allow traversal but not listing.
    // Files written in the build directory have no import path to check above it.
    const parent = posixDirname(path);
    const base = isPathUnderDir(root, path) ? posixNormalize(root)
      : parent === posixNormalize(dir) ? parent : nearestPackageDir(host.frontendFs, parent) ?? parent;
    for (let part = path; part !== base; part = posixDirname(part)) {
      if (!entries(posixDirname(part), path).has(posixBasename(part))) {
        throw new Error("Missing or incorrectly cased asset path: " + part);
      }
    }
    const seen = new Set<string>();
    for (const item of candidates(path)) {
      if (!entries(parent, path).has(posixBasename(item.path))) continue;
      const key = String(item.density) + String(item.dark);
      if (seen.has(key)) throw new Error("Duplicate asset variant: " + item.path);
      seen.add(key);
      const label = section.local + "asset" + rows.length;
      rows.push(`.ascii "${uri.slice(8)}"\n.quad ${label}-${symbol}, ${label}end-${label}, ${item.density}, ${item.dark ? 1 : 0}`);
      data.push(`${section.align}\n${label}:\n${dev ? ".ascii" : ".incbin"} ${quoted(item.path)}\n${label}end:`);
    }
  }
  const end = section.local + "assetsEnd";
  const source = host.join(dir, "assets.s");
  const obj = host.join(dir, "assets.o");
  // An asset stays in the program also when nothing in it reads the table. Mach-O says so on the symbol, ELF in the script below.
  host.writeFile(source, [section.start, section.align, `.globl ${symbol}`, ...section.format === "macho" ? [`.no_dead_strip ${symbol}`] : [], symbol + ":",
    `.quad ${end}-${symbol}`, `.long ${dev ? 1 : 0}, ${rows.length}`, ...rows, ...data, end + ":", ""].join("\n"));
  const result = await host.runTool(tc.linker, ["--target=" + tc.triple, "-c", source, "-o", obj]);
  if (result.status !== 0) throw new Error("Asset assembly failed: " + result.stderr);
  // ELF linkers otherwise merge .rodata.* input sections into .rodata.
  if (section.format === "elf") {
    const script = host.join(dir, "assets.ld");
    host.writeFile(script, `SECTIONS { ${section.elfName} : { KEEP(*(${section.elfName})) } } INSERT BEFORE .rodata;\n`);
    return [obj, "-Xlinker", "-T", "-Xlinker", script];
  }
  return [obj];
}

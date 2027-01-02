import type { CliHost } from "../cli-host.ts";
import type { LoadedProgram } from "../codegen/backend.ts";
import type { DriverHost } from "../host.ts";
import type { Toolchain } from "../project/prefix.ts";
import { objectReferences } from "../project/prefix.ts";

/** The functions a program in this process is entered by. */
export const PROGRAM_ENTRIES = ["lithprog_info", "lithprog_init", "lithprog_checkpoint", "lithprog_report"] as const;

/**
 * What the loader of the library reads: `lith_slot_count` (u64), then `lith_slots` (one pointer per slot) and `lith_imports`, the
 * NUL-terminated names the program takes from its host, ended by an empty one. The first `lith_slot_count` names are those of the
 * slots, in order; the others only have to be in the host's table.
 */
export const SLOT_SYMBOLS = ["lith_slot_count", "lith_slots", "lith_imports"] as const;

/** A jump through the slot at `slots + at`, by the architecture of the triple. */
function jump(arch: string, apple: boolean, slots: string, at: number): string {
  // ELF and COFF write their addresses alike
  const slot = `${slots}+${at}`;
  if (arch === "x86_64") return `  jmpq *${slot}(%rip)\n`;
  if (arch !== "aarch64" && arch !== "arm64") throw new Error("no program library for the architecture " + arch);
  const [page, offset] = apple ? [slot + "@PAGE", slot + "@PAGEOFF"] : [slot, ":lo12:" + slot];
  return `  adrp x16, ${page}\n  ldr x16, [x16, ${offset}]\n  br x16\n`;
}

/**
 * The part of a program library that stands for its host: the host exports nothing, so each function the objects call in it is here
 * a jump through a slot that the host fills after loading, and the layout guard, which is only referred to, is a byte whose name the
 * host has to know. `host`: the names in the host's table. ELF, Mach-O or COFF, by the triple.
 */
export function stubAssembly(objects: readonly Uint8Array[], host: ReadonlySet<string>, guard: string, triple: string): string {
  const apple = triple.includes("-apple-");
  const coff = triple.includes("-windows-");
  // Mach-O puts an underscore before each C name; the host's table has the C names
  const prefix = apple ? "_" : "";
  const refs = objectReferences(objects);
  const defined = new Set(refs.defined);
  const slots = [...new Set(refs.undefined)]
    .filter(symbol => !defined.has(symbol) && symbol.startsWith(prefix))
    .map(symbol => symbol.slice(prefix.length))
    .filter(name => name !== guard && host.has(name))
    .sort();
  // The names become assembly text: one that is not a plain symbol must not turn into something else there
  for (const name of [...slots, guard]) {
    if (!/^[A-Za-z_$.][A-Za-z0-9_$.]*$/.test(name)) throw new Error("not a symbol name: \"" + name + "\"");
  }
  const arch = triple.slice(0, triple.indexOf("-"));
  // In COFF what is not exported is private, and a symbol has no type to give
  const hide = (symbol: string) => coff ? "" : `  ${apple ? ".private_extern" : ".hidden"} ${symbol}\n`;
  const elf = !apple && !coff;
  const table = prefix + "lith_slots";
  let text = "  .text\n  .p2align 2\n";
  for (let i = 0; i < slots.length; i++) {
    const symbol = prefix + slots[i]!;
    text += `  .globl ${symbol}\n${hide(symbol)}${elf ? `  .type ${symbol},%function\n` : ""}${symbol}:\n${jump(arch, apple, table, i * 8)}`;
  }
  text += `  .data\n  .p2align 3\n  .globl ${prefix}lith_slot_count\n${prefix}lith_slot_count:\n  .quad ${slots.length}\n`;
  // Protected: the stubs address the slots directly
  text += `  .globl ${table}\n${elf ? `  .protected ${table}\n` : ""}${table}:\n  .zero ${Math.max(slots.length, 1) * 8}\n`;
  text += `  .globl ${prefix}${guard}\n${hide(prefix + guard)}${prefix}${guard}:\n  .byte 0\n`;
  // Code that computes with floating point refers to this word of the C runtime of Windows, which is not linked
  if (coff && refs.undefined.includes("_fltused")) text += "  .globl _fltused\n_fltused:\n  .long 0\n";
  text += apple ? "  .section __TEXT,__const\n" : coff ? "  .section .rdata,\"dr\"\n" : "  .section .rodata\n";
  text += `  .globl ${prefix}lith_imports\n${prefix}lith_imports:\n`;
  for (const name of [...slots, guard]) text += `  .asciz "${name}"\n`;
  text += "  .byte 0\n";
  if (elf) text += "  .section .note.GNU-stack,\"\",%progbits\n";
  return text;
}

/** dyld refuses a library that does not name libSystem. This names it, offering no symbol, so the link needs no SDK. */
const LIB_SYSTEM = "--- !tapi-tbd\ntbd-version: 4\ntargets: [ arm64-macos, x86_64-macos ]\ninstall-name: '/usr/lib/libSystem.B.dylib'\n...\n";

/**
 * Links the objects of a closed program into a shared library at `output` with no undefined symbol: whatever it calls outside itself,
 * the runtime and the C functions LLVM writes calls of, has to be among the host's names (llvm/src/program.ts). `workDir` takes the
 * two files made for the link.
 */
export async function linkProgramLibrary(
  host: Pick<DriverHost, "runTool" | "readFile" | "writeFile" | "join">,
  tc: Pick<Toolchain, "linker" | "linkerFlags">,
  objects: readonly string[],
  hostNames: ReadonlySet<string>,
  guard: string,
  triple: string,
  workDir: string,
  output: string,
): Promise<void> {
  const stubs = host.join(workDir, "host_stubs.s");
  host.writeFile(stubs, stubAssembly(objects.map(file => host.readFile(file)), hostNames, guard, triple));
  const apple = triple.includes("-apple-");
  const coff = triple.includes("-windows-");
  const names = [...PROGRAM_ENTRIES, ...SLOT_SYMBOLS];
  const exports = host.join(workDir, "exports");
  if (!coff) host.writeFile(exports, apple ? names.map(name => "_" + name + "\n").join("") : `{ global: ${names.join("; ")}; local: *; };\n`);
  const system = apple ? [host.join(workDir, "libSystem.tbd")] : [];
  for (const file of system) host.writeFile(file, LIB_SYSTEM);
  // The same objects give the same bytes: on macOS neither the output's path nor the objects' go into the library.
  // Nothing may be left undefined: what the objects call and the host does not have fails here, by name. So no library is named,
  // and none is searched for at load time
  const form = coff
    // lld-link takes each export by itself; /Brepro leaves the time of the link out
    ? ["-shared", "-nostdlib", "-Wl,/noentry", "-Wl,/Brepro", ...names.map(name => "-Wl,/export:" + name)]
    : apple
    ? ["-dynamiclib", "-nostdlib", "-Wl,-dead_strip", "-Wl,-S", "-Wl,-install_name,macro.dylib", `-Wl,-exported_symbols_list,${exports}`]
    : ["-shared", "-nostdlib", "-Wl,--no-undefined", "-Wl,-z,now", "-Wl,--gc-sections", "-Wl,--eh-frame-hdr", `-Wl,--version-script=${exports}`];
  const r = await host.runTool(tc.linker, [...tc.linkerFlags ?? ["-fuse-ld=lld"], ...form, "-o", output, stubs, ...objects, ...system]);
  if (r.status !== 0) throw new Error(`link of the macro program failed (${tc.linker}, exit code ${r.status}):\n${r.stderr}`);
}

/**
 * Loads the library in `file`. Its file system may be mounted noexec, where the loader cannot map code: a private copy in the
 * temporary directory is loaded then, as a cached command is run from one.
 */
export function loadLibrary(host: CliHost, load: (path: string) => LoadedProgram, file: string, digest: string): LoadedProgram {
  try {
    return load(file);
  } catch (first) {
    const dir = host.makeTempDir("lith-macro-exec-");
    let program: LoadedProgram | undefined;
    try {
      const copy = host.join(dir, "macro.so");
      host.writeFileAtomic(copy, host.readFile(file), false, 0o600);
      if (host.fileSha256(copy) !== digest) throw new Error("the copy is not the library that was linked");
      program = load(copy);
    } catch {
      throw new Error(`cannot load the macro program ${file}: ${first instanceof Error ? first.message : String(first)}. `
        + "A file system mounted noexec cannot hold it: give --cache-dir and TMPDIR directories that allow execution");
    } finally {
      if (program === undefined) host.removeDir(dir);
    }
    return removeLoaded(host, program, dir);
  }
}

/** Removes the directory that a library was loaded from. Windows does not remove a file that is loaded, so there it goes when the program is closed. */
export function removeLoaded(host: CliHost, program: LoadedProgram, dir: string): LoadedProgram {
  if (host.platform !== "win32") {
    host.removeDir(dir);
    return program;
  }
  return {
    entries: program.entries,
    close(): void {
      program.close();
      host.removeDir(dir);
    },
  };
}

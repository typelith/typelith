import { Args } from "./args.ts";
import { defaultCompilerOptions } from "../../fe/spec/required-options.ts";
import { EDITOR_TYPES } from "../project/editor-types.ts";

export function explain(argv: readonly string[]): { code: string; reason: string; rewrite: string } {
  const a = new Args(argv, [], []);
  a.count(1);
  const code = a.words[0]!.toUpperCase();
  switch (code) {
    case "TSS1064": return { code, reason: "A super or constructor assignment needs a resolvable setter or writable data descriptor.",
      rewrite: "Declare a setter on the base class, or assign an instance field via this.x = value." };
    case "LITH-FFI-001": return { code, reason: "The compiler binds C signatures statically at each direct dlopen call.",
      rewrite: "Call dlopen(path, { name: { arguments: [], return: 'void' } }) directly with a constant definitions table." };
    case "LITH-TC-002": return { code, reason: "A required runtime shard is missing from the local target prefix.",
      rewrite: "Run lith toolchain prepare --target <triple> for the target named in the diagnostic." };
    default: throw Error("Unknown diagnostic " + code);
  }
}

/** `dir` and the directories above it. */
export function upward(dirname: (path: string) => string, dir: string): string[] {
  const up = dirname(dir);
  return up === dir ? [dir] : [dir, ...upward(dirname, up)];
}

export interface Template {
  entry: string;
  /** Lines, as those of `files`. */
  source: string[];
  files?: Record<string, string[]>;
  package?: { dependencies?: Record<string, string>; lith?: { macros?: Record<string, object> } };
  compilerOptions?: object;
}

/** The packages without which a project of the template cannot be built. */
export function packagesOf({ package: pkg }: Template): string[] {
  return [...Object.keys(pkg?.dependencies ?? {}), ...Object.keys(pkg?.lith?.macros ?? {})];
}

/** The files of a new project. It needs no package but those of its template: the options are written out, and the editor finds the library by
 * the file that `lith` writes (project/editor-types.ts). */
export function scaffold(name: string, template: Template): Record<string, string | object> {
  const { entry, source } = template, files: Record<string, string[]> = { [entry]: source, ...template.files };
  const pkg = { name, private: true, type: "module", main: entry, ...template.package, lith: { editorTypes: true, ...template.package?.lith } };
  const config = { compilerOptions: { ...defaultCompilerOptions(), module: "ESNext", moduleResolution: "Bundler",
    target: "ESNext", noLib: true, types: [], noEmit: true, ...template.compilerOptions }, files: [entry], include: [EDITOR_TYPES] };
  return { ".vscode/launch.json": { version: "0.2.0", configurations: [{ name: "Attach to Lith",
      type: "pwa-node", request: "attach", address: "127.0.0.1", port: 9229,
      autoAttachChildProcesses: false, continueOnAttach: true }] }, "package.json": pkg, "tsconfig.json": config,
    ...Object.fromEntries(Object.keys(files).map(path => [path, files[path]!.join("\n") + "\n"])), "LITH.md": "# Lith\n\n`lith run` builds the program and runs it, `lith check` only checks it. Keep strict types and explicit imports.\n" };
}

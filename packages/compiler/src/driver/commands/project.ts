import { Args } from "./args.ts";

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

export interface Template {
  entry: string;
  source: string;
  package?: object;
  compilerOptions?: object;
}

export function scaffold(name: string, template: Template): Record<string, string | object> {
  const { entry, source } = template;
  const pkg = { name, private: true, type: "module", main: entry, devDependencies: { "@typelith/tsconfig": "*" }, ...template.package };
  const config = { extends: "@typelith/tsconfig", compilerOptions: { module: "ESNext", moduleResolution: "Bundler",
    target: "ESNext", ...template.compilerOptions }, files: [entry] };
  return { ".vscode/launch.json": { version: "0.2.0", configurations: [{ name: "Attach to Lith",
      type: "pwa-node", request: "attach", address: "127.0.0.1", port: 9229,
      autoAttachChildProcesses: false, continueOnAttach: true }] }, "package.json": pkg, "tsconfig.json": config,
    [entry]: source + "\n", "LITH.md": "# Lith\n\nRun `pnpm install`, then `lith check " + entry +
      "`. Keep strict types and explicit imports.\n" };
}

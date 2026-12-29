// TypeScript for repository tools and tests: typescript7's syntax tree and checker, on one `tsc --api` child per process.
import { API, ModuleKind, ModuleResolutionKind } from "typescript7/sync";
import { ScriptTarget, SyntaxKind } from "typescript7/ast";
import { createFileSystem, createFileSystemLayer } from "typescript7/fs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

export * from "typescript7/ast";
export { DiagnosticCategory, JsxEmit, ModifierFlags, ModuleKind, ModuleResolutionKind, ScriptKind, SymbolFlags, TypeFlags, TypeFormatFlags, formatDiagnostics } from "typescript7/sync";

let shared;
/** The child starts with the first request and ends with this process. */
export const api = () => shared ??= new API({ cwd: fileURLToPath(new URL("../../", import.meta.url)) });

// The child (7.1.2) drops a byte order mark and counts positions without it; a space in its place keeps them those of the text.
const unmarked = text => text.startsWith("\uFEFF") ? " " + text.slice(1) : text;

/** The tree of one file; the language follows the extension unless `scriptKind` says otherwise. Syntax errors do not throw. */
export function parse(file, text, scriptKind) {
  const retained = api().createSourceFile(file, unmarked(text), scriptKind === undefined ? {} : { scriptKind });
  retained.dispose(); // the tree is all here; only the child's copy goes
  return retained.sourceFile;
}

/** Syntax errors only (`pos`, `code`, `text`). A declaration file goes under another name: it has no output, which the child (7.1.2) cannot take. */
export const syntaxErrors = (file, text) => transpile(text, { fileName: file.endsWith("x") ? "module.tsx" : "module.ts" }).diagnostics ?? [];

/** Types erased, nothing else changed unless `compilerOptions` asks for it. */
export function transpile(text, { fileName, ...compilerOptions } = {}) {
  return api().transpileModule(unmarked(text), {
    fileName: fileName ?? (compilerOptions.jsx === undefined ? "module.ts" : "module.tsx"), reportDiagnostics: true,
    compilerOptions: { target: ScriptTarget.ESNext, module: ModuleKind.ESNext, ...compilerOptions },
  });
}

/** The string literals of a module's static and dynamic imports, in source order. */
export const importSpecifiers = (file, text) => [...parse(file, text).imports].sort((a, b) => a.pos - b.pos);

const resolvers = new WeakMap();
const BUNDLER = { moduleResolution: ModuleResolutionKind.Bundler, allowJs: true };
/** What an import in `file` loads (`resolvedFileName`, `packageId`), or undefined. One resolver, with its cache, per options object. */
export function resolveImport(specifier, file, compilerOptions = BUNDLER) {
  if (!resolvers.has(compilerOptions)) resolvers.set(compilerOptions, api().createModuleResolver(compilerOptions));
  return resolvers.get(compilerOptions).resolveModuleName(specifier, dirname(file)).resolvedModule;
}

/** A checked program; `using` it frees the child's copy. `virtual` maps absolute names to text over the real files; with `isolated` nothing else exists. */
export function createProgram(files, compilerOptions, { virtual = {}, isolated = false } = {}) {
  const fileSystem = (isolated ? createFileSystem : createFileSystemLayer)(Object.entries(virtual));
  const snapshot = api().createSnapshot({ createPrograms: [{ rootFiles: files, compilerOptions }], fileSystem });
  const program = snapshot.operation.createdPrograms[0];
  return { program, checker: program.getProject().checker, [Symbol.dispose]: () => snapshot.dispose() };
}

/** `scanner.scan()`, which (7.1.2 too) stays for ever on a `#` that starts no name: step over it. */
export function nextToken(scanner) {
  const kind = scanner.scan();
  if (kind === SyntaxKind.PrivateIdentifier && scanner.getTokenEnd() === scanner.getTokenStart()) scanner.resetTokenState(scanner.getTokenEnd() + 1);
  return kind;
}

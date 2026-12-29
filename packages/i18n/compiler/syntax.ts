// The Web transforms' TypeScript: one `tsc --api` child per process, started by the first parse and reused by every later one.
import * as ast from "typescript7/ast";
import { API, JsxEmit, ModuleKind, ScriptKind } from "typescript7/sync";
import type { RetainedSourceFile } from "typescript7/sync";

export { ast };
let parser: API | undefined;

/** Ends the child (a build or a dev server finished); the next request starts another. The end of the process also ends it. */
export function closeParser(): void {
  const open = parser;
  parser = undefined;
  open?.close();
}

/** A failed request can leave the channel out of step: drop the child, so the next request starts a new one. */
function request<T>(file: string, run: (api: API) => T): T {
  try {
    return run(parser ??= new API({ cwd: process.cwd() }));
  } catch (error) {
    closeParser();
    const reason = error instanceof Error ? error.message.split("\n", 1)[0] : String(error);
    throw new Error(`the TypeScript parser process failed on ${file}: ${reason}`, { cause: error });
  }
}

/** The child (7.1.2) drops a byte order mark and counts positions without it; a space in its place keeps them those of `text`. */
const unmarked = (text: string): string => text.startsWith("\uFEFF") ? " " + text.slice(1) : text;

export function parse(file: string, text: string): RetainedSourceFile {
  const scriptKind = /\.[cm]?tsx$/.test(file) ? ScriptKind.TSX : /\.[cm]?jsx?$/.test(file) ? ScriptKind.JSX : ScriptKind.TS;
  return request(file, (api) => api.createSourceFile(file, unmarked(text), { scriptKind }));
}

export interface SyntaxProblem {
  start: number;
  message: string;
}

/** The `paths` a tsconfig gives (`extends` followed), with the directories their targets may be relative to, and the configs it refers to. */
export function configPaths(file: string): { paths: Readonly<Record<string, readonly string[]>>; bases: string[]; references: string[] } {
  const config = request(file, (api) => api.parseConfigFile(file));
  const { paths, pathsBasePath, baseUrl } = config.options as { paths?: Record<string, string[]>; pathsBasePath?: string; baseUrl?: string };
  return {
    paths: paths ?? {},
    bases: [baseUrl, pathsBasePath].filter((base) => base !== undefined),
    references: (config.projectReferences ?? []).map((reference) => reference.path),
  };
}

const LF = 2; // NewLineKind.LF, which typescript7 does not export
/** `text` as an ES module for an ESNext host, its types erased; `mappings` leads back to `text`. */
export function eraseTypes(file: string, text: string): { code: string; mappings: string; problem: SyntaxProblem | undefined } {
  const out = request(file, (api) => api.transpileModule(unmarked(text), {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      target: ast.ScriptTarget.ESNext, module: ModuleKind.ESNext, jsx: JsxEmit.Preserve, newLine: LF, sourceMap: true, verbatimModuleSyntax: true,
    },
  }));
  const first = out.diagnostics?.[0];
  return {
    code: out.outputText.replace(/\/\/# sourceMappingURL=.*$/, ""),
    mappings: (JSON.parse(out.sourceMapText!) as { mappings: string }).mappings,
    problem: first && { start: first.pos, message: first.text },
  };
}

export function syntaxError(file: string, text: string): SyntaxProblem | undefined {
  return eraseTypes(file, text).problem;
}

/** The first syntax error of a parsed file. */
export function parseProblem(source: ast.SourceFile, file: string, text: string): SyntaxProblem | undefined {
  let broken: ast.Node | undefined;
  const find = (node: ast.Node): void => {
    if (broken !== undefined) return;
    if (node.flags & ast.NodeFlags.ThisNodeHasError) broken = node;
    else each(node, find);
  };
  find(source);
  return broken && (syntaxError(file, text) ?? { start: broken.pos, message: "syntax error" });
}

export interface ModuleReference {
  start: number;
  /** undefined: not a constant, so nobody can tell what it loads. */
  specifier: string | undefined;
  /** `new URL("…", import.meta.url)`: a Worker's module, or any other file. */
  url: boolean;
}

/** What a file loads: imports, re-exports, `import(…)` and `new URL(…, import.meta.url)`. */
export function moduleReferences(source: ast.SourceFile): ModuleReference[] {
  const found: ModuleReference[] = [];
  const add = (at: ast.Node, url = false): void => {
    found.push({ start: at.getStart(source), specifier: ast.isStringLiteralLikeNode(at) ? at.text : undefined, url });
  };
  const visit = (node: ast.Node): void => {
    if ((ast.isImportDeclaration(node) || ast.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) add(node.moduleSpecifier);
    else if (ast.isCallExpression(node) && node.expression.kind === ast.SyntaxKind.ImportKeyword) add(node.arguments[0] ?? node);
    else if (ast.isNewExpression(node) && ast.isIdentifier(node.expression) && node.expression.text === "URL") {
      const [path, base] = node.arguments ?? [];
      const here = base !== undefined && ast.isPropertyAccessExpression(base) && ast.isMetaProperty(base.expression) && base.name.text === "url";
      if (here && path !== undefined && ast.isStringLiteralLikeNode(path)) add(path, true);
    }
    each(node, visit);
  };
  visit(source);
  return found;
}

const BLOCK_SCOPED = ast.NodeFlags.Let | ast.NodeFlags.Const | ast.NodeFlags.Using;

/** forEachChild stops when the callback returns a truthy value: always wrap. */
export const each = (node: ast.Node, fn: (child: ast.Node) => void): void => {
  node.forEachChild((child: ast.Node): undefined => {
    fn(child);
    return undefined;
  });
};

/** Whether `name` at node is shadowed by a local declaration (parameter, var / let / const, function and class declaration, catch, for variable); with `within`, only declarations inside it count. */
export function shadowed(node: ast.Node, name: string, within?: ast.Node): boolean {
  const binds = (binding: ast.BindingName | undefined): boolean => {
    if (binding === undefined) return false;
    if (ast.isIdentifier(binding)) return binding.text === name;
    return binding.elements.some((entry: ast.Node) => ast.isBindingElement(entry) && binds(entry.name));
  };
  const statementBinds = (statement: ast.Statement): boolean => {
    if (ast.isVariableStatement(statement)) return statement.declarationList.declarations.some((declaration) => binds(declaration.name));
    if (ast.isFunctionDeclaration(statement) || ast.isClassDeclaration(statement)) return statement.name?.text === name;
    return false;
  };
  for (let parent: ast.Node | undefined = node.parent; parent !== undefined && parent !== within && !ast.isSourceFile(parent); parent = parent.parent) {
    if (ast.isFunctionLikeDeclaration(parent)) {
      const fn = parent;
      if (fn.parameters.some((parameter) => binds(parameter.name))) return true;
      if ((ast.isFunctionExpression(fn) || ast.isFunctionDeclaration(fn)) && fn.name?.text === name) return true;
      let hoisted = false;
      const scan = (child: ast.Node): void => {
        if (child !== fn && ast.isFunctionLikeDeclaration(child)) return;
        if (ast.isVariableDeclarationList(child) && (child.flags & BLOCK_SCOPED) === 0 && child.declarations.some((declaration) => binds(declaration.name))) hoisted = true;
        each(child, scan);
      };
      scan(fn);
      if (hoisted) return true;
    }
    if (ast.isClassExpression(parent) && parent.name?.text === name) return true;
    if (ast.isBlock(parent) && parent.statements.some(statementBinds)) return true;
    if (ast.isCaseBlock(parent) && parent.clauses.some((clause) => clause.statements.some(statementBinds))) return true;
    if (ast.isCatchClause(parent) && parent.variableDeclaration !== undefined && binds(parent.variableDeclaration.name)) return true;
    if (ast.isForStatement(parent) || ast.isForOfStatement(parent) || ast.isForInStatement(parent)) {
      const init = parent.initializer;
      if (init !== undefined && ast.isVariableDeclarationList(init) && init.declarations.some((declaration) => binds(declaration.name))) return true;
    }
  }
  return false;
}

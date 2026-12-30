// What one file refers to, read from its text alone: imports, paths into the repository, and names of packages, crates and native
// modules. inputs.mjs makes the graph of it. A path is computed as far as the text says it: `join(root, "tools", name)` is
// "tools/" and open, which stands for everything below.
import { posix } from "node:path";
import * as ts from "../lib/typescript.mjs";

// Data is itself. Of JSON only what configures a build leads further; what a package.json says, inputs.mjs reads
const SCRIPT = /\.[cm]?[jt]sx?$/, CONFIGURES = /(?:\.(?:sh|ya?ml|toml|nix|gradle|html|ps1|lean)|(?:^|\/)(?:tsconfig[\w.-]*|lith-native|suite)\.json)$/;
// In a string: a native module, a scoped package, a path, a file name
const TOKEN = /\blith:native:\w+|@[\w-]+\/[\w./-]*\w|(?:\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+\/?|[\w-]+(?:\.[\w-]+)*\.\w{1,6}\b/g;
// In a shell script: the command that a program in quotes is given, `"$lith" bindgen swift`
const COMMAND = /(?<=^\s*(?:exec )?"\$(?:\w+|\(.*\))" )[a-z]+(?= )/gm;
// In a text: `lith dev main.ts`, and flags anywhere
const TOLD = /(?<=\blith )[a-z]+\b|(?<![\w-])--[a-z][a-z-]*/g;
// `include!("x.rs")`, `#include "x.h"`
const INCLUDE = /(?<=\binclude(?:_str|_bytes)?!\(\s*"|^\s*#\s*include ")[^"]+(?=")/gm;
// A package that a program in a string imports: `node --input-type=module -e`
const IMPORTED = /(?<=\b(?:from|import)\s*\(?\s*["'])@[\w./-]+(?=["'])/g;
const JOIN = new Set(["join", "resolve"]), SAME = new Set(["fileURLToPath", "pathToFileURL", "realpathSync", "String", "normalize"]);
// These list a directory
const LIST = new Set(["readdirSync", "readdir", "opendirSync", "opendir", "globSync", "glob"]);

/**
 * The references of `file`, a path from the root of the repository:
 *   imports  [specifier, whether only types come from it]
 *   paths    { path, open, use, from, guess }. `use`: "start" of other paths, "listed", "given" to a function; `from`:
 *            [specifier, name] when it starts at a constant of another module; `guess`: the start is unknown, taken for the root
 *   tokens   what looks like a path or a name in its strings
 *   words    the same in strings with spaces, a program or a message: they name packages and data, and start nothing
 *   commands what a program is told to do: the first word of a list of arguments, and flags without their value
 *   told     what a function of another module is told: [specifier, text]
 *   exports  the constants that are paths, for `from`
 */
export function factsOf(file, text) {
  if (SCRIPT.test(file)) return scriptFacts(file, text);
  // `paths` of a tsconfig is a table: what an import resolves to is found at the import. inputs.mjs reads what is inherited
  if (/(?:^|\/)tsconfig[\w.-]*\.json$/.test(file)) text = text.replace(/"paths"\s*:\s*\{[^{}]*\}|"(?:extends|jsxImportSource)"\s*:\s*(?:"[^"]*"|\[[^\]]*\])/g, "");
  // the start of `"$here/../x"` is not known: it can be the directory of the script, or the root
  if (file.endsWith(".sh")) text = text.replace(/\$(?:\w+|\{\w+\})\//g, "./");
  if (/\.(?:rs|c|h|m)$/.test(file)) return { imports: [], paths: [], tokens: text.match(INCLUDE) ?? [], words: [], commands: [], told: [], exports: {} };
  // a tsconfig of another name
  const configures = CONFIGURES.test(file) || (file.endsWith(".json") && /^\s*\{\s*"extends"\s*:\s*"[^"]*tsconfig/.test(text));
  const code = !configures ? "" : /\.(?:json|html)$/.test(file) ? text : text.replace(/(?<=^|\s)(?:#|--\s).*/gm, "");
  return { imports: [], paths: [], tokens: [...tokensIn(code), ...file.endsWith(".sh") ? code.match(COMMAND) ?? [] : []], words: [], commands: file.endsWith(".sh") ? [...new Set([...code.match(COMMAND) ?? [], ...code.match(TOLD) ?? []])] : [], told: [], exports: {} };
}

const tokensIn = text => new Set(text.match(TOKEN));
const isPath = value => value.path !== undefined;
const orUnknown = values => values.length ? values : [{ text: "", open: true }];
const calleeOf = ({ expression }) => ts.isIdentifier(expression) ? expression.text : ts.isPropertyAccessExpression(expression) ? expression.name.text : "";

/** The path of `text` below `base`; `open` when `text` is only the start of what follows. */
function below(base, text, open) {
  if (base.open) return base;
  const joined = posix.join(base.path || ".", text || "."), path = joined === "." || joined === "./" ? "" : joined;
  return { ...base, file: false, path: open && path && (!text || text.endsWith("/")) && !path.endsWith("/") ? path + "/" : path, open };
}

/** The values of texts and paths written one after the other. */
function concat(parts) {
  let all = [{ text: "", open: false }];
  for (const part of parts) all = all.flatMap(value => value.open ? [value] : orUnknown(part).map(next => {
    if (isPath(value)) return isPath(next) ? value : { ...value, file: false, path: value.path + next.text, open: next.open };
    if (!isPath(next)) return { text: value.text + next.text, open: next.open };
    return value.text === "" || value.text === "file://" ? next : { text: value.text, open: true };
  }));
  return all;
}

function scriptFacts(file, text) {
  const tree = ts.parse(file, text), here = posix.dirname(file) === "." ? "" : posix.dirname(file);
  /** The functions that make a list of their last arguments, `(file, ...args) =>`. */
  const collecting = new Set();
  const constants = new Map(), functions = new Map(), imported = new Map(), modules = new Map();
  /** The module of `await import("./x")`. */
  const loaded = value => {
    const call = ts.isAwaitExpression(value) ? value.expression : value, first = ts.isCallExpression(call) && call.expression.kind === ts.SyntaxKind.ImportKeyword && call.arguments[0];
    return first && ts.isStringLiteral(first) ? first.text : undefined;
  };
  (function declare(node) {
    const defined = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ? node : ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) ? node.initializer : undefined;
    if (defined?.parameters.at(-1)?.dotDotDotToken && node.name && ts.isIdentifier(node.name)) collecting.add(node.name.text);
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isIdentifier(node.name)) {
      const value = node.initializer;
      if (loaded(value)) modules.set(node.name.text, loaded(value));
      else if (ts.isArrowFunction(value) && !ts.isBlock(value.body)) functions.set(node.name.text, value);
      else constants.set(node.name.text, [...constants.get(node.name.text) ?? [], value]);
    } else if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name) && loaded(node.initializer)) {
      for (const { name, propertyName } of node.name.elements) if (ts.isIdentifier(name)) imported.set(name.text, [loaded(node.initializer), (propertyName ?? name).text]);
    } else if (ts.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) for (const { name, propertyName } of bindings.elements) imported.set(name.text, [node.moduleSpecifier.text, (propertyName ?? name).text]);
      if (bindings && ts.isNamespaceImport(bindings)) modules.set(bindings.name.text, node.moduleSpecifier.text);
    }
    node.forEachChild(declare);
  })(tree);

  /** What an expression can be: `{ path, open }`, or `{ text, open }` for a string that is no path yet. Nothing: unknown. */
  function values(node, env = new Map(), depth = 0) {
    if (!node || depth > 12) return [];
    const next = (inner, inside = env) => values(inner, inside, depth + 1);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [{ text: node.text, open: false }];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) return next(node.expression);
    if (ts.isConditionalExpression(node)) return [...next(node.whenTrue), ...next(node.whenFalse)];
    if (ts.isIdentifier(node)) {
      if (env.has(node.text)) return env.get(node.text);
      if (constants.has(node.text)) return constants.get(node.text).flatMap(value => next(value, new Map()));
      return imported.has(node.text) ? [{ path: "", open: false, from: imported.get(node.text) }] : [];
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isMetaProperty(node.expression)) return node.name.text === "dirname" ? [{ path: here, open: false }]
        : ["filename", "url"].includes(node.name.text) ? [{ path: file, open: false, file: true }] : [];
      if (ts.isIdentifier(node.expression) && modules.has(node.expression.text)) return [{ path: "", open: false, from: [modules.get(node.expression.text), node.name.text] }];
      return ["href", "pathname"].includes(node.name.text) ? next(node.expression) : [];
    }
    if (ts.isTemplateExpression(node)) return concat([[{ text: node.head.text, open: false }], ...node.templateSpans.flatMap(span => [next(span.expression), [{ text: span.literal.text, open: false }]])]);
    if (ts.isBinaryExpression(node)) {
      const kind = node.operatorToken.kind;
      if (kind === ts.SyntaxKind.PlusToken) return concat([next(node.left), next(node.right)]);
      return kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken ? [...next(node.left), ...next(node.right)] : [];
    }
    const joined = (starts, parts) => parts.reduce((all, part) => all.flatMap(start => orUnknown(next(part)).map(value => isPath(value) ? value : below(start, value.text, value.open))), starts);
    if (ts.isNewExpression(node)) {
      const [path, base] = node.arguments ?? [];
      if (calleeOf(node) !== "URL" || !base) return [];
      return joined(next(base).filter(isPath).map(value => value.file ? { ...value, path: posix.dirname(value.path) } : value), [path]).map(value => ({ ...value, path: value.path.replace(/\?.*/, "") }));
    }
    if (!ts.isCallExpression(node)) return [];
    const name = calleeOf(node), [first, ...rest] = node.arguments;
    if (SAME.has(name)) return next(first);
    if (name === "dirname") return next(first).filter(isPath).map(value => ({ ...value, file: false, path: value.open ? value.path : posix.dirname(value.path) }));
    if (JOIN.has(name)) {
      const starts = next(first).map(value => isPath(value) ? value : { path: value.text, open: value.open, guess: true });
      return joined(starts.length || !rest.length ? starts : [{ path: "", open: false, guess: true }], rest);
    }
    const own = ts.isIdentifier(node.expression) && functions.get(name);
    return own ? next(own.body, new Map(own.parameters.map(({ name }, i) => [name.text, next(node.arguments[i])]))) : [];
  }

  const imports = [], paths = new Map(), tokens = new Set(), words = new Set(), commands = new Set(), told = new Map(), exports = {};
  const add = ({ path, open, from, guess }, use) => {
    const fact = { path: path === "." ? "" : path, open, ...(use && { use }), ...(from && { from }), ...(guess && { guess }) };
    paths.set(JSON.stringify(fact), fact);
  };
  const onlyTypes = clause => {
    if (!clause) return false;
    return clause.isTypeOnly === true || clause.phaseModifier === ts.SyntaxKind.TypeKeyword;
  };
  const useOf = ({ parent }) => {
    if (ts.isVariableDeclaration(parent) || (ts.isPropertyAssignment(parent) && parent.name.text === "cwd")) return "start";
    return ts.isCallExpression(parent) && LIST.has(calleeOf(parent)) ? "listed" : undefined;
  };
  (function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) imports.push([node.moduleSpecifier.text, ts.isExportDeclaration(node) ? node.isTypeOnly === true : onlyTypes(node.importClause)]);
      return;
    }
    if (ts.isImportTypeNode(node)) {
      if (node.argument?.literal?.text) imports.push([node.argument.literal.text, true]);
      return;
    }
    if (ts.isCallExpression(node)) {
      const [first] = node.arguments, name = calleeOf(node);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
        imports.push([first.text, false]);
        return;
      }
      // a module whose name is put together: from this file when it starts with a dot, and anything when nothing of it is known
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && first) for (const value of values(first)) {
        if (isPath(value)) add(value, "given");
        else if (/^\.{1,2}\//.test(value.text)) add({ path: posix.join(here, value.text), open: value.open }, "given");
        else if (value.open && value.text.startsWith("@")) imports.push([value.text + "*", false]);
        else if (value.open && value.text === "") add({ path: "", open: true }, "given");
      }
      if (!JOIN.has(name) && !SAME.has(name) && name !== "dirname") for (const argument of node.arguments) {
        if (ts.isIdentifier(argument) || (ts.isPropertyAccessExpression(argument) && ts.isMetaProperty(argument.expression))) for (const value of values(argument)) if (isPath(value)) add(value, LIST.has(name) ? "listed" : "given");
        // `reject(file, "test", entry)`, and `runCommand(host, "test")` of another module
        if (ts.isStringLiteral(argument) && collecting.has(name)) commands.add(argument.text);
        else if (ts.isStringLiteral(argument) && /^\.\.?\//.test(imported.get(name)?.[0])) told.set(JSON.stringify([imported.get(name)[0], argument.text]), [imported.get(name)[0], argument.text]);
      }
    }
    // `spawn(lith, ["dev", file])`, but not `for (const mode of ["dev", "release"])` or `["dev", "release"].map(…)`
    if (ts.isArrayLiteralExpression(node) && node.elements[0] && ts.isStringLiteral(node.elements[0]) && !ts.isForOfStatement(node.parent) && !ts.isPropertyAccessExpression(node.parent)) commands.add(node.elements[0].text);
    // `["-sourcepath", stubs]`
    if (ts.isArrayLiteralExpression(node)) for (const item of node.elements) if (ts.isIdentifier(item)) for (const value of values(item)) if (isPath(value)) add(value, "given");
    const computed = ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTemplateExpression(node) || ts.isBinaryExpression(node);
    const found = computed ? values(node).filter(isPath) : [];
    for (const value of found) add(value, useOf(node));
    // the parts of a path are no paths of their own; the list in `[a, b].join(":")` is
    if (found.length && (ts.isCallExpression(node) || ts.isNewExpression(node))) { visit(node.expression); return; }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      for (const token of tokensIn(node.text)) (/\s/.test(node.text.trim()) ? words : tokens).add(token);
      if (/\s/.test(node.text)) for (const specifier of node.text.match(IMPORTED) ?? []) imports.push([specifier, false]);
      for (const told of node.text.match(TOLD) ?? []) commands.add(told);
      if (/^[a-z][\w-]{2,40}$/.test(node.text)) tokens.add(node.text); // a crate, a command of lith
    }
    // `{ camera: ["index"] }`: the keys of a table can be names of directories
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) tokens.add(node.name.text);
    node.forEachChild(visit);
  })(tree);
  for (const name of constants.keys()) {
    const found = values(constants.get(name)[0]).filter(value => isPath(value) && !value.guess);
    if (found.length) exports[name] = found.map(({ path, open, from }) => ({ path, open, ...(from && { from }) }));
  }
  return { imports, paths: [...paths.values()], tokens: [...tokens], words: [...words], commands: [...commands], told: [...told.values()], exports };
}

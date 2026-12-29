// Only synchronous, independent programs can share an output stream; the rest run alone, with an explicit reason for
// every exclusion. Two forms of a shared program:
//   - verbatim (corpus-run): the program's text is a module of its own, the module a build of it alone compiles. An
//     uncaught exception ends the process, so corpus-run runs every program of a failed shard again alone.
//   - wrapped (corpus-ext, which compares scripts with a Node run of the same shard): the script becomes a function whose
//     exception is caught and reported in its frame. Local classes cannot capture enclosing bindings (TSS1010) and
//     function properties need module scope, so those scripts are excluded.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as ts from "../lib/typescript.mjs";

// Names that reach the process, the event loop or another program's output.
const SHARED = /^(?:process|globalThis|setTimeout|setInterval|queueMicrotask|Promise|Worker|localStorage|sessionStorage|fetch|serve|EventSource|WebSocket|then)$/;

/** Why `c` cannot share a process, or undefined. */
export function isolationReason(c, source, verbatim = false) {
  const d = c.directives;
  if (c.outcome !== "ok" || c.expectedFile.endsWith(".located.dev.expected")) return "process outcome";
  if (!verbatim && (d.deviation || c.expectedFile.endsWith(".dev.expected"))) return "non-Node outcome";
  if (c.io || c.ffiLibrary || d.isolate || d.internals || d.includes.length || d.tz || d.maxVmMb) return "process settings";
  if (existsSync(join(dirname(c.file), "package.json"))) return "own package";
  const tree = ts.parse(c.file, source);
  let reason = verbatim ? undefined : moduleScope(tree);
  function visit(n) {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && /^\.\.?\//.test(n.moduleSpecifier.text)) reason = "several files";
    else if (ts.isFunctionDeclaration(n) && n.name?.text === "main" && n.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) reason = "entry main";
    else if (ts.isModuleDeclaration(n) && n.name.text === "global") reason = "global types";
    else if (!verbatim && (ts.isClassDeclaration(n) || ts.isClassExpression(n))) reason = "class scope";
    else if ((ts.isIdentifier(n) && SHARED.test(n.text)) || n.kind === ts.SyntaxKind.AsyncKeyword || ts.isAwaitExpression(n)) reason = "async or global";
    if (!reason) n.forEachChild(visit);
  }
  if (!reason) visit(tree);
  return reason;
}

function moduleScope(tree) {
  if (ts.isExternalModule(tree)) return "module";
  // The subset requires function property initializers at module scope.
  const functions = new Set();
  for (const s of tree.statements) {
    if (ts.isFunctionDeclaration(s)) functions.add(s.name?.text);
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) {
      if (d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))) functions.add(d.name.text);
    }
    if (ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression)) {
      const target = s.expression.left;
      if (ts.isPropertyAccessExpression(target) && functions.has(target.expression.text)) return "function properties";
    }
  }
  return undefined;
}

export function shards(cases, maxPerShard = 250) {
  const groups = [];
  const n = Math.ceil(cases.length / maxPerShard);
  for (let i = 0; i < n; i++) {
    groups.push(cases.slice(Math.floor(i * cases.length / n), Math.floor((i + 1) * cases.length / n)));
  }
  return groups;
}

export function bundle(cases, verbatim = false) {
  // A deterministic delimiter keeps the compilation cache hot. Any unexpected,
  // missing or duplicated frame is fatal, including output after the last case.
  const marker = "D78-" + createHash("sha256").update(JSON.stringify(cases.map(c => c.name))).digest("hex");
  const modules = new Map();
  if (verbatim) {
    modules.set("mark.ts", `export function mark(i: number): void { console.log("${marker} " + i + " OK"); }\n`);
    // Imports evaluate in order, so run_<i> reports program i before program i + 1 starts.
    const source = cases.map((c, i) => {
      modules.set(`case_${i}.ts`, readFileSync(c.file, "utf8"));
      modules.set(`run_${i}.ts`, `import "./case_${i}.js";\nimport { mark } from "./mark.js";\nmark(${i});\n`);
      return `import "./run_${i}.js";\n`;
    }).join("");
    return { source, marker, modules };
  }
  const source = cases.map((c, i) => {
    const text = readFileSync(c.file, "utf8");
    const tree = ts.parse(c.file, text);
    const name = "case_" + i;
    // Keep function declarations (especially generic ones) at module scope
    // if the rest of the script only invokes them. Moving a captured binding
    // without its declaration would change the program.
    const split = tree.statements.every(s => ts.isFunctionDeclaration(s) || ts.isExpressionStatement(s)
      || ts.isTypeAliasDeclaration(s) || ts.isInterfaceDeclaration(s));
    let declarations = "", body = "";
    if (split) {
      for (const s of tree.statements) {
        if (ts.isExpressionStatement(s)) body += s.getFullText(tree);
        else declarations += s.getFullText(tree);
      }
    } else body = text;
    modules.set(name + ".ts", declarations + "\nexport function " + name + "(): void {\n" + body + "\n}\n");
    return `import { ${name} } from "./${name}.js";
try {
  case_${i}();
  console.log("${marker} ${i} OK");
} catch (error) {
  console.log("${marker} ${i} ERR", error instanceof Error ? error.name : typeof error);
}`;
  }).join("\n");
  return { source, marker, modules };
}

export function frames(bytes, marker, count) {
  const results = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    const at = bytes.indexOf(marker, offset);
    const end = bytes.indexOf(10, at);
    const prefix = marker + " " + i + " ";
    const line = bytes.toString("utf8", at, end);
    if (at < offset || end < 0 || !line.startsWith(prefix)) throw Error("invalid frame " + i);
    results.push({ stdout: bytes.subarray(offset, at), status: line.slice(prefix.length) });
    offset = end + 1;
  }
  if (offset !== bytes.length) throw Error("unframed trailing output");
  return results;
}

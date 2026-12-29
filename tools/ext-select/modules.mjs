import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import * as ts from "../lib/typescript.mjs";

const common = readFileSync(join(import.meta.dirname, "harness/assert.ts"), "utf8").trim();
function moduleFiles(c) {
  let harness = c.harness;
  const files = {};
  if (harness.includes(common)) {
    files["assert.ts"] = common + "\nexport { assert, Test262Error, compareArray, $isSameValue, $formatValue, $prefixed };\nexport type { ErrorMatcher };\n";
    harness = harness.replace(common, 'import { assert, Test262Error, compareArray, $isSameValue, $formatValue, $prefixed, type ErrorMatcher } from "../assert.js";');
  }
  files["case.ts"] = harness + "\n" + c.body;
  return files;
}

// The emitted file and every import must agree on the JS extension.
function jsFile(file) {
  const { dir, name, ext } = posix.parse(file);
  return ext === ".ts" ? posix.format({ dir, name, ext: ".js" }) : file;
}

function emit(dir, name, source, js) {
  const file = join(dir, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  if (!js) return;
  let code;
  try { code = stripTypeScriptTypes(source); }
  catch {
    const result = ts.transpile(source, { verbatimModuleSyntax: true });
    if (result.diagnostics?.length) throw Error("TS" + result.diagnostics[0].code);
    code = result.outputText;
  }
  writeFileSync(join(dir, jsFile(name)), code);
}

// Separate ESM directories preserve @filename imports, including re-exports.
// A completion frame after each module graph also detects a missing execution.
export function materialize(dir, index, c, js = false) {
  const files = c.harness ? moduleFiles(c) : c;
  const imports = [];
  for (const [name, source] of Object.entries(files)) {
    if (c.harness && name === "assert.ts") {
      if (!existsSync(join(dir, name))) emit(dir, name, source, js);
      continue;
    }
    let text = source;
    if (!c.harness) {
      const tree = ts.parse(name, source);
      for (const stmt of [...tree.statements].reverse()) {
        if (!stmt.moduleSpecifier) continue;
        const spec = stmt.moduleSpecifier.text, pos = stmt.moduleSpecifier.getStart(tree);
        const target = posix.join(posix.dirname(name), spec);
        const match = [target, target + ".ts", target + "/index.ts", target.replace(/\.js$/, ".ts")].find(x => Object.hasOwn(files, x));
        if (!match) throw Error("unresolved import " + spec);
        const ref = "./" + jsFile(posix.relative(posix.dirname(name), match));
        text = text.slice(0, pos + 1) + ref + text.slice(pos + 1 + spec.length);
      }
    }
    emit(dir, index + "/" + name, text, js);
    const path = "./" + index + "/" + jsFile(name);
    if (c.async && c.harness) {
      imports.push(asyncEntry(index, path));
    } else imports.push(`import "${path}";`);
  }
  return imports.join("\n");
}

export function asyncEntry(index, path) {
  return `import { $completion as $done${index} } from "${path}";
await $done${index};
console.log("PASS");`;
}

// corpus-ext executes a second Node comparison of the complete ESM graph.
// Keep async lifetimes and direct writes to global builtins out of shared graphs.
// The first oracle always uses a fresh process, including for indirect writes.
export function needsOwnGraph(c) {
  if (c.async) return true;
  const sf = ts.parse("case.ts", c.body);
  function visit(n) {
    let target;
    if (ts.isBinaryExpression(n) && ts.isAssignmentOperator(n.operatorToken.kind)) target = n.left;
    if (ts.isDeleteExpression(n)) target = n.expression;
    if ((ts.isPostfixUnaryExpression(n) || ts.isPrefixUnaryExpression(n)) &&
        (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken)) target = n.operand;
    if (target && (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))) {
      while (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) target = target.expression;
      if (ts.isIdentifier(target) && Object.hasOwn(globalThis, target.text)) return true;
    }
    return n.forEachChild(visit);
  }
  return !!visit(sf);
}

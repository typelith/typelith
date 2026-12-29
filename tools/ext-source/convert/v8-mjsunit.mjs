// V8's mjsunit functional tests as programs of the subset. Optimizer intrinsics are removed, the calls stay;
// the assertions are those of convert/swc-exec.mjs. A file that pokes at the engine otherwise is dropped.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as ts from "../../lib/typescript.mjs";
import { Drop, drop, apply, countChecks, noVar, paramTypes, program, sample, sabotage } from "./swc-exec.mjs";
export { accounting, sabotage } from "./swc-exec.mjs";

// Requests to the compiler and the tiers. They change when code is optimized, never what it computes.
const TIERING = new Set(["PrepareFunctionForOptimization", "OptimizeFunctionOnNextCall", "OptimizeMaglevOnNextCall",
  "OptimizeOsr", "DeoptimizeFunction", "DeoptimizeNow", "NeverOptimizeFunction", "ClearFunctionFeedback",
  "BaselineOsr", "CompileBaseline", "EnsureFeedbackVectorForFunction", "DebugPrint", "DisableOptimizationFinalization",
  "FinalizeOptimization", "WaitForBackgroundOptimization", "MajorGCForCompilerTesting", "HeapObjectVerify", "TurbofanStaticAssert"]);
const STATUS = new Set(["assertOptimized", "assertUnoptimized", "assertMaglevved", "assertNotMaglevved"]);
const HOOKS = /(?<![.\w$])(gc|load|quit|read|readbuffer|writeFile|eval|MajorGCForTesting)\s*\(|\b(d8|Sandbox|Realm|Worker|WebAssembly|SharedArrayBuffer|Atomics)\b|new Function\b|\bassertPromiseResult\b/;

/** `%Name(...);` of TIERING and the status assertions become `;`. Any other intrinsic is renamed __intrinsic_Name,
 *  which drops the part of the file that holds it. */
export function intrinsics(text) {
  let out = "", at = 0;
  const re = /(%|(?<![.\w$])(?=assert(?:Not)?(?:Unoptimized|Optimized|Maglevved)\s*\())([A-Za-z]\w*)\s*\(/g;
  for (let m; (m = re.exec(text));) {
    const [, percent, name] = m;
    const line = text.slice(text.lastIndexOf("\n", m.index) + 1, m.index);
    if (/^\s*\/\/|["'`]/.test(line)) continue;
    if (percent && !/^[A-Z]/.test(name)) continue;
    const keep = () => { out += text.slice(at, m.index) + "__intrinsic_" + name + "("; at = re.lastIndex; };
    if (percent ? !TIERING.has(name) : !STATUS.has(name)) { if (percent) keep(); continue; }
    const before = text.slice(0, m.index).replace(/\/\/[^\n]*\n/g, "\n").trimEnd();
    if (before && !/[;{})]$/.test(before)) { keep(); continue; }
    let depth = 1, i = re.lastIndex;
    for (; i < text.length && depth; i++) depth += text[i] === "(" ? 1 : text[i] === ")" ? -1 : 0;
    const rest = /^\s*;?/.exec(text.slice(i))[0];
    if (depth || (!rest.endsWith(";") && !/^[^\S\n]*(\n|\}|\/\/|$)/.test(text.slice(i)))) { keep(); continue; }
    out += text.slice(at, m.index) + ";";
    at = i + rest.length;
    re.lastIndex = at;
  }
  return out + text.slice(at);
}

/** assertThrows(f, E) and assertInstanceof(x, C) name a class, which the subset cannot pass as a value. */
export function classAssertions(text) {
  const sf = ts.parse("case.js", text);
  const edits = [];
  const src = x => text.slice(x.getStart(sf), x.end);
  const visit = n => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const name = n.expression.text, [a, b] = n.arguments;
      if (name === "assertThrows" || name === "assertDoesNotThrow") {
        if (!a || ts.isStringLiteralLikeNode(a)) drop("assertThrows on source text");
        const is = name === "assertThrows" && b && ts.isIdentifier(b) ? `, (e: unknown): boolean => e instanceof ${b.text}` : "";
        edits.push({ start: n.getStart(sf), end: n.end, text: `${name === "assertThrows" ? "toThrows" : "noThrow"}(${src(a)}${is})` });
        return;
      }
      if (name === "assertInstanceof" && a && b) {
        edits.push({ start: n.getStart(sf), end: n.end, text: `assertTrue(${src(a)} instanceof ${src(b)})` });
        return;
      }
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return apply(text, edits);
}

const isUnit = s => ts.isBlock(s) || (ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) &&
  ts.isParenthesizedExpression(s.expression.expression)) || (ts.isExpressionStatement(s) && ts.isParenthesizedExpression(s.expression) &&
  ts.isCallExpression(s.expression.expression));
const isPlain = s => ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isEmptyStatement(s) ||
  (ts.isVariableStatement(s) && s.declarationList.declarations.every(d => !d.initializer || ts.isLiteralExpression(d.initializer)));

/** A file of self-contained closures gives one program per closure, so a rejected one takes no other with it. */
export function split(text) {
  const sf = ts.parse("case.js", text);
  const units = sf.statements.filter(isUnit), rest = sf.statements.filter(s => !isUnit(s));
  if (units.length < 2 || !rest.every(isPlain)) return [text];
  const src = x => text.slice(x.getStart(sf), x.end);
  const shared = rest.filter(s => !ts.isEmptyStatement(s));
  return units.map(u => [...shared.map(src), src(u)].join("\n"));
}

/** Literal arguments of calls to the file's own functions, made at the top level or in closures that run at once,
 *  go through opaque.ts: without that a release build may fold the whole call and never run the optimized code. */
export function opaque(text) {
  const sf = ts.parse("case.ts", text);
  const own = new Set();
  const names = n => {
    if (ts.isFunctionDeclaration(n) && n.name) own.add(n.name.text);
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (ts.isFunctionExpression(n.initializer) || ts.isArrowFunction(n.initializer))) own.add(n.name.text);
    n.forEachChild(names);
  };
  names(sf);
  const edits = [];
  const src = x => text.slice(x.getStart(sf), x.end);
  const put = (x, f) => edits.push({ start: x.getStart(sf), end: x.end, text: `${f}(${src(x)})` });
  const wrap = a => {
    const operand = ts.isPrefixUnaryExpression(a) && a.operator === ts.SyntaxKind.MinusToken ? a.operand : a;
    if (ts.isNumericLiteral(operand) || (ts.isIdentifier(operand) && /^(NaN|Infinity)$/.test(operand.text))) put(a, "opaqueN");
    else if (a.kind === ts.SyntaxKind.TrueKeyword || a.kind === ts.SyntaxKind.FalseKeyword) put(a, "opaqueB");
    else if (ts.isStringLiteral(a)) put(a, "opaqueS");
    else if (ts.isArrayLiteralExpression(a)) a.elements.forEach(wrap);
    else if (ts.isObjectLiteralExpression(a)) a.properties.forEach(p => { if (ts.isPropertyAssignment(p)) wrap(p.initializer); });
  };
  const visit = n => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && own.has(n.expression.text)) n.arguments.forEach(wrap);
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isClassDeclaration(n))) return;
    if ((ts.isFunctionExpression(n) || ts.isArrowFunction(n)) && !ts.isParenthesizedExpression(n.parent)) return;
    n.forEachChild(visit);
  };
  visit(sf);
  return apply(text, edits);
}

function part(id, text) {
  const hook = /__intrinsic_(\w+)/.exec(text);
  if (hook) drop("intrinsic %" + hook[1]);
  if (HOOKS.test(text.replace(/\/\/[^\n]*/g, ""))) drop("d8 or engine hook, eval");
  if (!/(?<![.\w$])(assert\w+|console\.log)\s*\(/.test(text)) drop("checks nothing");
  const checks = countChecks(text, "js");
  // Typed before the literals are hidden: the type of an argument is that of the literal.
  const plain = paramTypes(classAssertions(noVar(text))), hidden = opaque(plain);
  const out = [program(id, plain, checks)];
  // The literal form tests what the optimizer folds, the opaque one what it emits.
  if (hidden !== plain) out.push(program(id + "#opaque", hidden, checks));
  return out;
}

export function convertOne(id, source, debug = false) {
  if (/^\/\/ Flags:.*(expose-gc|sandbox|fuzz|expose-externalize|memory-corruption|expose-wasm)/m.test(source)) drop("engine flags");
  if (/^\s*(import|export)\s|\bimport\s*\(/m.test(source)) drop("import or export");
  const text = intrinsics(source.replace(/^\/\/.*\n/gm, "")).replace(/(?<![.\w$])print\s*\(/g, "console.log(");
  if (ts.syntaxErrors("case.js", text).length) drop("syntax the parser refuses");
  const parts = split(text), out = [];
  let reason;
  for (const [i, p] of parts.entries()) {
    try { out.push(...part(parts.length > 1 ? `${id}#${i}` : id, p)); } catch (e) {
      if (debug) console.log("part dropped", id, i, parts.length, e.message);
      if (!(e instanceof Drop)) throw e;
      reason = e;
    }
  }
  if (!out.length) throw reason;
  return out;
}

// The optimization tests that look at values: integer truncation, numeric ranges, loops.
const DIRS = ["compiler", "turboshaft", "maglev"];
const VALUES = /(?<![.\w$])assert(Equals|NotEquals|Same|True|False|ArrayEquals)\s*\(/;
const TOPIC_NAME = /int|trunc|range|loop|osr|shift|overflow|word32|float|round|mod|div|mul|add|sub|math|max|min|abs|neg|smi|bound|induction|phi|number|bit|compare|clz|imul|floor|ceil|sign|safe|escape/i;
const TOPIC_TEXT = /\| 0\b|>>>|<<|>>|Math\.(?!random)|\bfor \(|\bwhile \(/;
export function convert(dir, options) {
  const base = join(dir, "v8/test/mjsunit");
  const files = DIRS.flatMap(d => readdirSync(join(base, d), { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith(".js"))
    .map(e => join(base, d, e.name)))
    .filter(f => {
      const text = readFileSync(f, "utf8");
      return VALUES.test(text) && (TOPIC_NAME.test(f.slice(base.length)) || TOPIC_TEXT.test(text));
    });
  const all = DIRS.flatMap(d => readdirSync(join(base, d), { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith(".js")));
  return sample(base, files, options, (id, source) => convertOne(id, source, options.debug), all.length - files.length);
}

export function selfTest() {
  const [a, ao, b] = convertOne("t.js", `// Flags: --allow-natives-syntax
(function A() { function f(x) { return x | 0; } %PrepareFunctionForOptimization(f); assertEquals(1, f(1.5));
  %OptimizeFunctionOnNextCall(f); assertEquals(2, f(-2)); assertOptimized(f); assertMaglevved(f); })();
(function B() { var o = 1; assertThrows(() => null.x, TypeError); assertEquals(1, o); })();
`);
  const main = a.files["main.ts"] + b.files["main.ts"];
  for (const want of ["function f(x: number)", 'import { hit, finish, threw, assertEquals } from "./check.js";', "let o = 1;",
    "try { hit(1); assertEquals(1, f(1.5)); } catch (e) { threw(e); }", "toThrows(() => null.x, (e: unknown): boolean => e instanceof TypeError)", "finish();"])
    if (!main.includes(want)) throw Error(`v8 converter: no ${want} in\n${main}`);
  if (a.checks !== 2 || b.checks !== 2 || ao.checks !== 2) throw Error(`v8 converter counts ${a.checks} ${b.checks} ${ao.checks}`);
  if (/%|assertOptimized|assertMaglevved|opaque/.test(main)) throw Error("v8 converter left an intrinsic\n" + main);
  for (const want of ["f(opaqueN(1.5))", "f(opaqueN(-2))", 'import { opaqueN } from "./opaque.js";'])
    if (!ao.files["main.ts"].includes(want)) throw Error(`v8 converter: no ${want} in\n${ao.files["main.ts"]}`);
  for (const bad of ["%ArrayBufferDetach(a); assertTrue(true);", "assertTrue(%IsSmi(1));", "gc(); assertTrue(true);", "function f() { assertTrue(true); }\n%HaveSameMap(f, f);"]) {
    let dropped = false;
    try { convertOne("t.js", bad); } catch (e) { dropped = e instanceof Drop; if (!dropped) throw e; }
    if (!dropped) throw Error("v8 converter accepted " + bad);
  }
}

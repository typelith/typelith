// swc's executable fixtures (exec.js / exec.ts; babel-exec comes from Babel) as programs of the subset.
// Also holds what v8-mjsunit shares: the typed assertion module, parameter types and the program assembly.
// Rewrites of var come from tools/ext-select. A file the converter cannot do faithfully is dropped with a reason.
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import * as ts from "../../lib/typescript.mjs";
import { assemble } from "../../ext-select/harness-convert.mjs";

export class Drop extends Error {}
export const drop = reason => { throw new Drop(reason); };

// Every assertion prints what it saw and whether it held, one line each, and goes on: a wrong value does not hide the
// ones after it. finish() prints "checks <n>", the number of the source's check sites that ran, and throws when an
// assertion did not hold; under Node that is "reference".
export const CHECK = `let count: number = 0;
let failed: number = 0;
const seen = new Set<number>();

function plain(value: unknown): unknown {
  if (typeof value === "number") return Number.isFinite(value) && (value !== 0 || 1 / value > 0) ? value : "#" + show(value);
  if (value === undefined || typeof value === "bigint" || typeof value === "function") return "#" + show(value);
  return value;
}

// instanceof and Array.isArray narrow unknown to "any" containers, which the subset refuses.
function isList(v: unknown): v is unknown[] { return Array.isArray(v); }
function isMap(v: unknown): v is Map<unknown, unknown> { return v instanceof Map; }
function isSet(v: unknown): v is Set<unknown> { return v instanceof Set; }

function show(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return value === 0 && 1 / value === -Infinity ? "-0" : String(value);
  if (typeof value === "boolean" || value === undefined || value === null) return String(value);
  if (typeof value === "bigint") return String(value) + "n";
  if (typeof value === "function") return "function";
  if (isList(value)) return "[" + value.map((x: unknown): string => show(x)).join(", ") + "]";
  if (value instanceof Error) return value.name + ": " + value.message;
  if (isMap(value)) {
    const parts: string[] = [];
    value.forEach((v: unknown, k: unknown): void => { parts.push(show(k) + " => " + show(v)); });
    return "Map{" + parts.join(", ") + "}";
  }
  if (isSet(value)) {
    const parts: string[] = [];
    value.forEach((v: unknown): void => { parts.push(show(v)); });
    return "Set{" + parts.join(", ") + "}";
  }
  if (value instanceof Int8Array || value instanceof Uint8Array || value instanceof Uint8ClampedArray || value instanceof Int16Array || value instanceof Uint16Array || value instanceof Int32Array || value instanceof Uint32Array || value instanceof Float32Array || value instanceof Float64Array) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) parts.push(show(value[i]));
    return "[" + parts.join(", ") + "]";
  }
  return JSON.stringify(value, (key: string, v: unknown): unknown => plain(v)) ?? "object";
}

function report(ok: boolean, what: string): void {
  count++;
  if (!ok) failed++;
  console.log(count + (ok ? " ok " : " FAIL ") + what);
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return typeof a !== "number" || a !== 0 || 1 / a === 1 / (b as number);
  return typeof a === "number" && typeof b === "number" && a !== a && b !== b;
}

function equal(a: unknown, b: unknown): boolean {
  if (typeof a === "function" || typeof b === "function") return a === b;
  return show(a) === show(b);
}

export function hit(id: number): void { seen.add(id); }
export function hitWith<T>(id: number, value: T): T { seen.add(id); return value; }
export function finish(): void {
  console.log("assertions " + count);
  console.log("checks " + seen.size);
  if (failed > 0) throw new Error(failed + " assertions do not hold");
}

export function toBe(actual: unknown, expected: unknown): void { report(same(actual, expected), show(actual)); }
export function notToBe(actual: unknown, expected: unknown): void { report(!same(actual, expected), show(actual)); }
export function toEqual(actual: unknown, expected: unknown): void { report(equal(actual, expected), show(actual)); }
export function notToEqual(actual: unknown, expected: unknown): void { report(!equal(actual, expected), show(actual)); }

export function threw(e: unknown): void { report(false, "threw " + (e instanceof Error ? e.name + ": " + e.message : show(e))); }
export function toThrows(f: () => unknown, is: (e: unknown) => boolean = (e: unknown): boolean => true): void {
  try {
    f();
  } catch (e) {
    report(is(e), "threw " + (e instanceof Error ? e.name : show(e)));
    return;
  }
  report(false, "did not throw");
}
export function noThrow(f: () => unknown): void { f(); report(true, "no throw"); }
export function message(e: unknown): string { return e instanceof Error ? e.message : String(e); }

export function it(name: string, f: () => unknown): void { console.log("it " + name); f(); }
export function describe(name: string, f: () => unknown): void { console.log("describe " + name); f(); }

export function assertEquals(expected: unknown, actual: unknown, text?: string): void { report(equal(actual, expected), show(actual)); }
export function assertNotEquals(expected: unknown, actual: unknown, text?: string): void { report(!equal(actual, expected), show(actual)); }
export function assertSame(expected: unknown, actual: unknown, text?: string): void { report(same(actual, expected), show(actual)); }
export function assertNotSame(expected: unknown, actual: unknown, text?: string): void { report(!same(actual, expected), show(actual)); }
export function assertArrayEquals(expected: unknown, actual: unknown, text?: string): void { report(show(actual) === show(expected), show(actual)); }
export function assertEqualsDelta(expected: number, actual: number, delta: number, text?: string): void { report(Math.abs(expected - actual) <= delta, show(actual)); }
export function assertTrue(actual: unknown, text?: string): void { report(actual === true, show(actual)); }
export function assertFalse(actual: unknown, text?: string): void { report(actual === false, show(actual)); }
export function assertNull(actual: unknown, text?: string): void { report(actual === null, show(actual)); }
export function assertNotNull(actual: unknown, text?: string): void { report(actual !== null, show(actual)); }
export function assertUndefined(actual: unknown, text?: string): void { report(actual === undefined, show(actual)); }
export function assertNotUndefined(actual: unknown, text?: string): void { report(actual !== undefined, show(actual)); }
export function assertUnreachable(text?: string): void { report(false, "unreachable"); }
`;
// Values the compiler cannot see through: the zero and the empty string come from the environment at run time.
export const OPAQUE = `import { env } from "lith:process";
const zero: number = Number(env["LITH_EXT_ZERO"] ?? "0");
const empty: string = env["LITH_EXT_EMPTY"] ?? "";
export function opaqueN(x: number): number { return x - zero; }
export function opaqueB(x: boolean): boolean { return x !== (zero !== 0); }
export function opaqueS(x: string): string { return x + empty; }
`;
const ASSERTIONS = [...CHECK.matchAll(/^export function (assert\w+|toBe|notToBe|toEqual|notToEqual|toThrows|noThrow)\(/gm)].map(m => m[1]);
export const CHECK_NAMES = [...CHECK.matchAll(/^export function (\w+)/gm)].map(m => m[1]);

export const apply = (text, edits) => edits.sort((a, b) => b.start - a.start)
  .reduce((out, e) => out.slice(0, e.start) + e.text + out.slice(e.end), text);

/** var -> let, the way the test262 converter does it (its other harness rewrites do nothing to these sources). */
export function noVar(text) {
  if (!/\bvar\b/.test(text)) return text;
  let body;
  try { body = assemble({ includes: [], flags: ["async"] }, text).body; } catch { drop("var rewrite failed"); }
  return body.slice(1);
}

const FALSY = { toBeUndefined: a => `(${a}) === undefined`, toBeNull: a => `(${a}) === null`,
  toBeDefined: a => `(${a}) !== undefined`, toBeTruthy: a => `!!(${a})`, toBeFalsy: a => `!(${a})`, toBeNaN: a => `Number.isNaN(${a})` };
const BINARY = { toContain: (a, b) => `(${a}).includes(${b})`, toBeInstanceOf: (a, b) => `(${a}) instanceof ${b}`,
  toBeGreaterThan: (a, b) => `(${a}) > (${b})`, toBeGreaterThanOrEqual: (a, b) => `(${a}) >= (${b})`,
  toBeLessThan: (a, b) => `(${a}) < (${b})`, toBeLessThanOrEqual: (a, b) => `(${a}) <= (${b})`,
  toMatch: (a, b) => b.startsWith("/") ? `(${b}).test(${a})` : `(${a}).includes(${b})` };

function matcher(name, negated, actual, args) {
  const [b] = args;
  const not = negated ? "notTo" : "to";
  if (name === "toBe") return `${not}${negated ? "Be" : "Be"}(${actual}, ${b})`;
  if (name === "toEqual" || name === "toStrictEqual") return `${not}Equal(${actual}, ${b})`;
  if (FALSY[name]) return `toBe(${FALSY[name](actual)}, ${!negated})`;
  if (BINARY[name]) return `toBe(${BINARY[name](actual, b)}, ${!negated})`;
  if (name === "toHaveLength") return `${not}Be((${actual}).length, ${b})`;
  if (name === "toHaveProperty" && /^(["'])[\w$]+\1$/.test(b ?? "")) {
    if (args.length === 1) return `toBe(${b} in (${actual}), ${!negated})`;
    if (!negated) return `toEqual((${actual})[${b}], ${args[1]})`;
  }
  if (name === "toThrow" || name === "toThrowError") {
    if (negated) return args.length ? drop("not.toThrow with argument") : `noThrow(${actual})`;
    if (!args.length) return `toThrows(${actual})`;
    if (/^["'`]/.test(b)) return `toThrows(${actual}, (e: unknown): boolean => message(e).includes(${b}))`;
    if (b.startsWith("/")) return `toThrows(${actual}, (e: unknown): boolean => (${b}).test(message(e)))`;
    if (/^[A-Z]\w*$/.test(b)) return `toThrows(${actual}, (e: unknown): boolean => e instanceof ${b})`;
    drop("toThrow with an expression");
  }
  drop("matcher " + (negated ? "not." : "") + name);
}

/** expect(a).[not.]toX(b) -> toX(a, b). Nested ones are done in a later round. */
export function expects(text, ext) {
  for (let round = 0; round < 6 && /\bexpect\b/.test(text); round++) {
    const sf = ts.parse("case." + ext, text);
    const edits = [];
    let left = false;
    const visit = n => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        let at = n.expression.expression, negated = false;
        if (ts.isPropertyAccessExpression(at) && at.name.text === "not") { negated = true; at = at.expression; }
        if (ts.isCallExpression(at) && ts.isIdentifier(at.expression) && at.expression.text === "expect") {
          if (at.arguments.length !== 1) drop("expect with other than one argument");
          const src = x => text.slice(x.getStart(sf), x.end);
          edits.push({ start: n.getStart(sf), end: n.end, text: matcher(n.expression.name.text, negated, src(at.arguments[0]), n.arguments.map(src)) });
          return;
        }
      }
      if (ts.isIdentifier(n) && n.text === "expect") left = true;
      n.forEachChild(visit);
    };
    visit(sf);
    if (!edits.length) { if (left) drop("other use of expect"); break; }
    text = apply(text, edits);
  }
  return text;
}

const VIRTUAL = "/ext-engines/case.ts";
const OPTIONS = { strict: true, lib: ["lib.esnext.d.ts", "lib.dom.d.ts"], types: [], target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext };
const NUMERIC = new Set(["MinusToken", "AsteriskToken", "SlashToken", "PercentToken", "AsteriskAsteriskToken",
  "LessThanLessThanToken", "GreaterThanGreaterThanToken", "GreaterThanGreaterThanGreaterThanToken", "AmpersandToken",
  "BarToken", "CaretToken", "LessThanToken", "GreaterThanToken", "LessThanEqualsToken", "GreaterThanEqualsToken",
  "MinusEqualsToken", "AsteriskEqualsToken", "SlashEqualsToken", "PercentEqualsToken"].map(k => ts.SyntaxKind[k]));

/** One round: annotate the untyped parameters whose type the call sites (else arithmetic on them) settle. */
function typeRound(text) {
  using project = ts.createProgram([VIRTUAL], OPTIONS, { virtual: { [VIRTUAL]: text } });
  const { program, checker } = project;
  const sf = program.getSourceFile(VIRTUAL);
  const nameOf = t => checker.typeToString(t, sf, ts.TypeFormatFlags.NoTruncation);
  const bad = s => /\b(any|never|unknown)\b|\{ \[|typeof |import\(|__/.test(s) || s.length > 200;
  const symbol = n => n && (ts.isIdentifier(n) && n.parent && ts.isShorthandPropertyAssignment(n.parent)
    ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n));
  const functions = [], calls = [];
  const visit = n => {
    if ((ts.isCallExpression(n) || ts.isNewExpression(n))) {
      const c = n.expression;
      const s = symbol(ts.isPropertyAccessExpression(c) ? c.name : c);
      if (s) calls.push([s, n.arguments ?? []]);
    }
    if (n.parameters && n.body) functions.push(n);
    n.forEachChild(visit);
  };
  visit(sf);
  const edits = [];
  let missing = 0;
  for (const fn of functions) {
    const own = ts.isConstructorDeclaration(fn) ? fn.parent.name
      : fn.name ?? (ts.isVariableDeclaration(fn.parent) || ts.isPropertyAssignment(fn.parent) ? fn.parent.name : undefined);
    const s = symbol(own);
    fn.parameters.forEach((p, i) => {
      if (p.type || p.initializer) return;
      const t = checker.getTypeAtLocation(p.name);
      const rest = !!p.dotDotDotToken;
      if (!/\bany\b/.test(nameOf(t))) return;
      missing++;
      if (!ts.isIdentifier(p.name)) return;
      const types = new Set();
      let optional = false, unknown = false;
      for (const [callee, args] of calls) {
        if (!s || callee !== s) continue;
        if (args.some(a => ts.isSpreadElement(a))) { unknown = true; continue; }
        for (const a of rest ? args.slice(i) : [args[i]]) {
          if (!a) { optional = true; continue; }
          const name = nameOf(checker.getBaseTypeOfLiteralType(checker.getTypeAtLocation(a)));
          // A call of the function inside itself says nothing new.
          if (bad(name)) { unknown = true; continue; }
          types.add(name.includes("=>") ? `(${name})` : name);
        }
      }
      if (!types.size) {
        let arithmetic = false;
        const uses = n => {
          if (ts.isIdentifier(n) && n.text === p.name.text && n !== p.name) {
            const q = n.parent;
            if (ts.isBinaryExpression(q) && NUMERIC.has(q.operatorToken.kind)) arithmetic = true;
            if ((ts.isPrefixUnaryExpression(q) || ts.isPostfixUnaryExpression(q)) && q.operator !== ts.SyntaxKind.ExclamationToken) arithmetic = true;
          }
          n.forEachChild(uses);
        };
        uses(fn);
        if (arithmetic && !rest && !unknown) types.add("number");
      }
      if (!types.size || types.size > 3) return;
      let type = [...types].sort().join(" | ");
      if (rest) type = `(${type})[]`;
      const bare = ts.isArrowFunction(fn) && fn.parameters.length === 1 && !text.slice(fn.getStart(sf), p.getStart(sf)).includes("(");
      const note = (optional && !rest ? "?" : "") + ": " + type;
      if (bare) edits.push({ start: p.getStart(sf), end: p.end, text: `(${p.name.text}${note})` });
      else edits.push({ start: p.name.end, end: p.name.end, text: note });
    });
  }
  return { missing, edits };
}

export function paramTypes(text) {
  for (let round = 0; round < 5; round++) {
    const { missing, edits } = typeRound(text);
    if (!missing) return text;
    if (!edits.length) drop("parameter type unknown");
    text = apply(text, edits);
  }
  drop("parameter type unknown");
}

/** The check sites a source text has: what finish() has to report. assertUnreachable must not run, so it is none. */
export function countChecks(text, ext) {
  const sf = ts.parse("case." + ext, text);
  let n = 0;
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const c = node.expression;
      if (ts.isIdentifier(c) && (c.text === "expect" || c.text === "print" || (/^assert[A-Z]/.test(c.text) && !NOT_CHECKS.test(c.text)))) n++;
      if (ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === "console") n++;
    }
    node.forEachChild(visit);
  };
  visit(sf);
  return n;
}
const NOT_CHECKS = /^assert(Not)?(Optimized|Unoptimized|Maglevved)$|^assertUnreachable$/;

/** Marks every check site with its number, and lets an assertion statement catch its own throw. */
function mark(body, ext) {
  const sf = ts.parse("case." + ext, body);
  let sites = 0;
  const src = x => body.slice(x.getStart(sf), x.end);
  // Text of a node with the sites inside it marked.
  const render = node => {
    const edits = [];
    const inner = n => { n.forEachChild(c => walk(c, edits, node.getStart(sf))); };
    inner(node);
    return apply(src(node), edits);
  };
  const isCheck = n => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && ASSERTIONS.includes(n.expression.text);
  const isLog = n => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
    ts.isIdentifier(n.expression.expression) && n.expression.expression.text === "console";
  const walk = (n, edits, base) => {
    const at = x => ({ start: x.getStart(sf) - base, end: x.end - base });
    if (ts.isExpressionStatement(n) && (isCheck(n.expression) || isLog(n.expression))) {
      const id = ++sites, call = render(n.expression);
      edits.push({ ...at(n), text: isLog(n.expression) ? `{ hit(${id}); ${call}; }` : `try { hit(${id}); ${call}; } catch (e) { threw(e); }` });
      return;
    }
    // In expression position the first argument carries the mark.
    if ((isCheck(n) || isLog(n)) && n.arguments.length) {
      const id = ++sites, first = n.arguments[0];
      edits.push({ ...at(first), text: `hitWith(${id}, ${render(first)})` });
      n.arguments.slice(1).forEach(a => walk(a, edits, base));
      return;
    }
    n.forEachChild(c => walk(c, edits, base));
  };
  const edits = [];
  sf.forEachChild(c => walk(c, edits, 0));
  return apply(body, edits);
}

export function program(id, body, checks, ext = "js") {
  if (!checks) drop("checks nothing");
  const text = mark(body, ext);
  const later = /\basync\b|\bawait\b|\.then\b/.test(text);
  const whole = text.trimEnd() + "\n" + (later ? "setTimeout((): void => finish(), 0);\n" : "finish();\n");
  const imports = (names, from) => {
    const used = names.filter(n => new RegExp(`(?<![.\\w$])${n}\\s*(<[^>]*>)?\\(`).test(whole) && !new RegExp(`function\\s+${n}\\b`).test(whole));
    return used.length ? `import { ${used.join(", ")} } from "./${from}.js";\n` : "";
  };
  const opaque = imports(["opaqueN", "opaqueB", "opaqueS"], "opaque");
  return { id, checks, files: { "main.ts": imports(CHECK_NAMES, "check") + opaque + whole, "check.ts": CHECK,
    ...(opaque ? { "opaque.ts": OPAQUE } : {}) } };
}

/** The first assertion reports the opposite and another value (a program that only prints: its first line changes).
 *  The program still ends normally with the same count, so only the comparison can turn it red. */
export function sabotage(c) {
  const check = c.files["check.ts"]
    .replace('console.log(count + (ok ? " ok " : " FAIL ") + what);', 'console.log(count + (ok === (count !== 1) ? " ok " : " FAIL ") + what + (count === 1 ? " sabotaged" : ""));')
    .replace("if (failed > 0) throw", "if (failed > 1000000000) throw");
  if (check === c.files["check.ts"]) throw Error("sabotage does not fit check.ts");
  const main = c.files["main.ts"];
  const asserts = /(?<![.\w$])(assert\w+|toBe|notToBe|toEqual|notToEqual|toThrows|noThrow)\(/.test(main.replace(/^import .*$/gm, ""));
  return { files: { "check.ts": check, ...(asserts ? {} : { "main.ts": main.replace(/console\.(\w+)\(/, 'console.$1("sabotaged", ') }) } };
}

let tally = { source: 0, converted: 0, skipped: {} };
export const accounting = () => tally;

/** Files in an order that does not follow directories, so that a limited run is a sample of the whole. The unit of
 *  accounting() is the file; `outside` are files of the source that the scope leaves out. */
export function sample(dir, files, { limit, skip = 0, batch = Infinity }, one, outside = 0) {
  const key = f => createHash("sha256").update(relative(dir, f)).digest("hex");
  const order = files.map(f => [key(f), f]).sort().map(x => x[1]);
  const out = [], dropped = {}, examples = {};
  let tried = 0, converted = 0;
  for (const file of order.slice(skip)) {
    if (out.length >= limit || tried >= batch) break;
    tried++;
    const id = relative(dir, file);
    try { out.push(...one(id, readFileSync(file, "utf8"))); converted++; } catch (e) {
      const reason = e instanceof Drop ? e.message : "converter error: " + String(e.message).split("\n")[0].slice(0, 80);
      dropped[reason] = (dropped[reason] ?? 0) + 1;
      (examples[reason] ??= []).length < 3 && examples[reason].push(id);
    }
  }
  tally = { source: files.length + outside, converted, skipped: { ...dropped,
    ...(outside && { "outside the scope": outside }), ...(files.length > tried && { "not tried in this run": files.length - tried }) } };
  console.log("converter", JSON.stringify({ files: files.length, outside, skipped: skip, tried, programs: out.length, dropped, examples }));
  return out;
}

export function convertOne(id, source) {
  const ext = id.endsWith(".ts") ? "ts" : "js";
  if (/decorator/i.test(id) || /^\s*@[A-Za-z_(]/m.test(source)) drop("decorators (skipped)");
  if (/\brequire\s*\(/.test(source)) drop("require");
  if (/^\s*(import|export)\s|\bimport\s*\(/m.test(source)) drop("import or export");
  if (ts.syntaxErrors("case." + ext, source).length) drop("syntax the parser refuses");
  if (/(?<![.\w$])eval\s*\(|new Function\b/.test(source)) drop("eval");
  if (/\bvar\b/.test(source) && ext === "ts") drop("var in TypeScript");
  return [program(id, paramTypes(expects(noVar(source), ext)), countChecks(source, ext), ext)];
}

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? walk(join(dir, e.name)) : /^exec\.[jt]s$/.test(e.name) ? [join(dir, e.name)] : []);

export function convert(dir, options) {
  return sample(join(dir, "swc"), walk(join(dir, "swc")), options, convertOne);
}

export function selfTest() {
  const [c] = convertOne("t/exec.js", "var a = 1;\nfunction f(x, y) { return x + y; }\nexpect(f(a, 2)).toBe(3);\nexpect(() => f(1, 2)).not.toThrow();\n");
  const main = c.files["main.ts"];
  for (const want of ['import { hit, finish, toBe, threw, noThrow } from "./check.js";', "let a = 1;", "function f(x: number, y: number)",
    "try { hit(1); toBe(f(a, 2), 3); } catch (e) { threw(e); }", "try { hit(2); noThrow(() => f(1, 2)); }", "finish();"])
    if (!main.includes(want)) throw Error(`swc converter: no ${want} in\n${main}`);
  if (c.checks !== 2) throw Error("swc converter counts " + c.checks);
  if (!sabotage(c).files["check.ts"].includes("sabotaged")) throw Error("swc sabotage");
  for (const bad of ["expect(1).toMatchSnapshot();", "const x = require('a');", "function g(p) { return p; }"]) {
    let dropped = false;
    try { convertOne("t/exec.js", bad); } catch (e) { dropped = e instanceof Drop; if (!dropped) throw e; }
    if (!dropped) throw Error("swc converter accepted " + bad);
  }
}

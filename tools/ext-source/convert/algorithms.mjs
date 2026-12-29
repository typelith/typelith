// TheAlgorithms/TypeScript: every jest test file, the sources it imports and a thin typed test module make one program.
// deno-std.mjs uses the same pieces for Deno.test files.
//
// A test prints "<name> pass" or "<name> throw <error name>", every assertion prints the actual value. The upstream
// assertions have to hold in Node (the program exits 1 otherwise: category "reference").
//
// Rewrites (all here, none by hand):
//   imports end in .js; `any` -> `unknown`; `x?: T` members -> `x?: T | undefined`; `export default X` -> `export { X as default }`
//   test.each(table) is expanded to one test per row; toThrow(...) takes a predicate instead of a class
//   then, as long as the checker (with the options lith requires) reports them: `!` where a value is possibly undefined,
//   `return undefined` (TS7030), `import type` (TS1484), `override` (TS4114)
//   a test that still has a type error is removed and counted
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import * as ts from "../../lib/typescript.mjs";

export const HARNESS = `import { inspect, isDeepStrictEqual } from "lith:cli";

export type Body = () => void | Promise<void>;
export type Match = (error: unknown) => boolean;

class Scope {
  name: string;
  parent: Scope | null;
  before: Body[] = [];
  after: Body[] = [];
  constructor(name: string, parent: Scope | null) {
    this.name = name;
    this.parent = parent;
  }
}
class Case {
  name: string;
  body: Body;
  scope: Scope;
  constructor(name: string, body: Body, scope: Scope) {
    this.name = name;
    this.body = body;
    this.scope = scope;
  }
}
class AssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssertionError";
  }
}
const cases: Case[] = [];
let current = new Scope("", null);

export function describe(name: string, fn: () => void): void {
  const outer = current;
  current = new Scope(outer.name + name + " > ", outer);
  fn();
  current = outer;
}
export function it(name: string, body: Body): void {
  cases.push(new Case(current.name + name, body, current));
}
export function test(name: string, body: Body): void {
  it(name, body);
}
export function beforeEach(fn: Body): void {
  current.before.push(fn);
}
export function afterEach(fn: Body): void {
  current.after.push(fn);
}
let stepsFailed = 0;
export async function step(name: string, fn: Body): Promise<void> {
  try {
    await fn();
    console.log("  step " + name + " pass");
  } catch (error) {
    stepsFailed++;
    console.log("  step " + name + " throw " + errorName(error));
  }
}
let seed = 0x2545f491;
export function seededRandom(): number {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
}
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "non-Error " + typeof error;
}
let corrupting = false;
export function corrupt(): void {
  corrupting = true;
}
function report(line: string): void {
  console.log(corrupting ? line + " (made wrong)" : line);
  corrupting = false;
}
export async function finish(): Promise<void> {
  let failed = 0;
  for (const c of cases) {
    const before = stepsFailed;
    const chain: Scope[] = [];
    for (let s: Scope | null = c.scope; s !== null; s = s.parent) chain.push(s);
    try {
      for (let i = chain.length - 1; i >= 0; i--) for (const hook of chain[i]!.before) await hook();
      await c.body();
      for (const s of chain) for (const hook of s.after) await hook();
      if (stepsFailed > before) failed++;
      console.log(c.name + (stepsFailed > before ? " throw step" : " pass"));
    } catch (error) {
      failed++;
      console.log(c.name + " throw " + errorName(error));
    }
  }
  console.log("tests " + cases.length + " failed " + failed);
  console.log("checks " + cases.length);
  if (failed > 0) throw new Error("upstream assertions failed");
}

function show(value: unknown, depth: number): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value);
  if (typeof value === "bigint") return String(value) + "n";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "function") return "function";
  if (typeof value !== "object") return typeof value;
  if (depth > 8) return "...";
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    let out = "[";
    for (const item of items) out += show(item, depth + 1) + ",";
    return out + "]" + items.length;
  }
  if (value instanceof Uint8Array) return numbers("u8", value);
  if (value instanceof Uint8ClampedArray) return numbers("u8c", value);
  if (value instanceof Int8Array) return numbers("i8", value);
  if (value instanceof Uint16Array) return numbers("u16", value);
  if (value instanceof Int16Array) return numbers("i16", value);
  if (value instanceof Uint32Array) return numbers("u32", value);
  if (value instanceof Int32Array) return numbers("i32", value);
  if (value instanceof Float32Array) return numbers("f32", value);
  if (value instanceof Float64Array) return numbers("f64", value);
  if (value instanceof Map) {
    const map: Map<unknown, unknown> = value;
    let out = "map{";
    for (const [k, v] of map) out += show(k, depth + 1) + "=>" + show(v, depth + 1) + ",";
    return out + "}" + map.size;
  }
  if (value instanceof Set) {
    const set: Set<unknown> = value;
    let out = "set{";
    for (const item of set) out += show(item, depth + 1) + ",";
    return out + "}" + set.size;
  }
  if (value instanceof Date) return "date " + String(value.getTime());
  if (value instanceof RegExp) return "regexp " + String(value);
  if (value instanceof Error) return "error " + value.name + " " + JSON.stringify(value.message);
  // inspect stops after 100 items of an array anywhere below; an object is walked here instead
  const entries: [string, unknown][] = Object.entries(value);
  if (entries.length === 0) return inspect(value, { depth: null });
  let out = "{";
  for (const [key, item] of entries) out += JSON.stringify(key) + ":" + show(item, depth + 1) + ",";
  return out + "}";
}
function numbers(kind: string, items: Iterable<number>): string {
  let out = kind + "[", n = 0;
  for (const item of items) {
    out += (Object.is(item, -0) ? "-0" : String(item)) + ",";
    n++;
  }
  return out + "]" + n;
}
function checksum(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}
function print(value: unknown): void {
  const text = show(value, 0);
  report("  = " + (text.length > 300 ? text.slice(0, 300) + "..." + text.length + " #" + checksum(text) : text));
}
function check(ok: boolean, message: string): void {
  if (!ok) throw new AssertionError(message);
}

class Expectation {
  actual: unknown;
  negated: boolean;
  constructor(actual: unknown, negated: boolean) {
    this.actual = actual;
    this.negated = negated;
    print(actual);
  }
  get not(): Expectation {
    return new Expectation(this.actual, !this.negated);
  }
  #holds(ok: boolean, what: string): void {
    check(ok !== this.negated, what);
  }
  toBe(expected: unknown): void {
    this.#holds(Object.is(this.actual, expected), "toBe");
  }
  toEqual(expected: unknown): void {
    this.#holds(isDeepStrictEqual(this.actual, expected), "toEqual");
  }
  toStrictEqual(expected: unknown): void {
    this.#holds(isDeepStrictEqual(this.actual, expected), "toStrictEqual");
  }
  toBeNull(): void {
    this.#holds(this.actual === null, "toBeNull");
  }
  toBeDefined(): void {
    this.#holds(this.actual !== undefined, "toBeDefined");
  }
  toBeUndefined(): void {
    this.#holds(this.actual === undefined, "toBeUndefined");
  }
  toBeTruthy(): void {
    this.#holds(Boolean(this.actual), "toBeTruthy");
  }
  toBeFalsy(): void {
    this.#holds(!this.actual, "toBeFalsy");
  }
  toBeCloseTo(expected: number, digits: number = 2): void {
    const actual = this.actual;
    this.#holds(typeof actual === "number" && (actual === expected || Math.abs(expected - actual) < Math.pow(10, -digits) / 2), "toBeCloseTo");
  }
}
export function expect(actual: unknown): Expectation {
  return new Expectation(actual, false);
}

function thrown(fn: () => unknown, match: Match | undefined, includes: string | undefined): void {
  try {
    fn();
  } catch (error) {
    report("  threw " + errorName(error) + (error instanceof Error ? " " + JSON.stringify(error.message) : ""));
    if (match !== undefined) check(match(error), "another error class");
    if (includes !== undefined) check(error instanceof Error && error.message.includes(includes), "another message");
    return;
  }
  throw new AssertionError("did not throw");
}
export function expectThrows(fn: () => unknown, match?: Match, includes?: string): void {
  thrown(fn, match, includes);
}
export function expectNotThrows(fn: () => unknown): void {
  fn();
}
export function assert(value: unknown, message?: string): void {
  print(value);
  check(Boolean(value), message ?? "assert");
}
export function assertFalse(value: unknown, message?: string): void {
  print(value);
  check(!value, message ?? "assertFalse");
}
export function assertEquals(actual: unknown, expected: unknown, message?: string): void {
  print(actual);
  check(isDeepStrictEqual(actual, expected), message ?? "assertEquals");
}
export function assertNotEquals(actual: unknown, expected: unknown, message?: string): void {
  print(actual);
  check(!isDeepStrictEqual(actual, expected), message ?? "assertNotEquals");
}
export function assertStrictEquals(actual: unknown, expected: unknown, message?: string): void {
  print(actual);
  check(Object.is(actual, expected), message ?? "assertStrictEquals");
}
export function assertNotStrictEquals(actual: unknown, expected: unknown, message?: string): void {
  print(actual);
  check(!Object.is(actual, expected), message ?? "assertNotStrictEquals");
}
export function assertExists(value: unknown, message?: string): void {
  print(value);
  check(value !== undefined && value !== null, message ?? "assertExists");
}
export function assertMatch(actual: string, expected: RegExp, message?: string): void {
  print(actual);
  check(expected.test(actual), message ?? "assertMatch");
}
export function assertStringIncludes(actual: string, expected: string, message?: string): void {
  print(actual);
  check(actual.includes(expected), message ?? "assertStringIncludes");
}
export function assertGreater(actual: number, expected: number, message?: string): void {
  print(actual);
  check(actual > expected, message ?? "assertGreater");
}
export function assertLess(actual: number, expected: number, message?: string): void {
  print(actual);
  check(actual < expected, message ?? "assertLess");
}
export function assertThrows(fn: () => unknown, match?: Match, includes?: string, message?: string): void {
  thrown(fn, match, includes);
}
export async function assertRejects(fn: () => Promise<unknown>, match?: Match, includes?: string): Promise<void> {
  try {
    await fn();
  } catch (error) {
    report("  rejected " + errorName(error) + (error instanceof Error ? " " + JSON.stringify(error.message) : ""));
    if (match !== undefined) check(match(error), "another error class");
    if (includes !== undefined) check(error instanceof Error && error.message.includes(includes), "another message");
    return;
  }
  throw new AssertionError("did not reject");
}
`;

// ---- text edits ----

/** Edits are [start, end, text]; an edit inside one already taken is dropped (a later pass sees it again). */
export function apply(text, edits) {
  let out = "", at = 0;
  for (const [start, end, value] of [...edits].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (start < at) continue;
    out += text.slice(at, start) + value;
    at = end;
  }
  return out + text.slice(at);
}
export function walk(node, visit) {
  visit(node);
  node.forEachChild(child => { walk(child, visit); });
}
const startOf = (node, sf) => node.getStart(sf);
export const textOf = (node, sf) => sf.text.slice(startOf(node, sf), node.end);
export const count = (tally, key, n = 1) => { tally[key] = (tally[key] ?? 0) + n; };

/** Rewrites that need no checker. */
const nullish = (node, sf) => node.kind === ts.SyntaxKind.NullKeyword || textOf(node, sf) === "undefined";

/** `Array(n)` is any[] to the checker. The element type comes from the declaration, or from a literal that fills it. */
function typedArray(node, sf, edits, done, tally) {
  const array = x => x && (ts.isCallExpression(x) || ts.isNewExpression(x)) && textOf(x.expression, sf) === "Array" && !x.typeArguments ? x : undefined;
  const give = (call, type) => {
    if (done.has(call)) return;
    done.add(call);
    edits.push([call.expression.end, call.expression.end, `<${type}>`]);
    count(tally, "Array(n) typed");
  };
  if (ts.isVariableDeclaration(node) && node.type && ts.isArrayTypeNode(node.type)) {
    let value = node.initializer;
    while (value && !array(value) && ts.isCallExpression(value) && ts.isPropertyAccessExpression(value.expression)) value = value.expression.expression;
    if (array(value)) give(value, textOf(node.type.elementType, sf));
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "fill") {
    const call = array(node.expression.expression), value = node.arguments[0];
    if (!call || !value) return;
    const text = textOf(value, sf);
    const type = /^-?(\d[\d_.e]*|Infinity)$/.test(text) ? "number" : /^(true|false)$/.test(text) ? "boolean" : /^["'`]/.test(text) ? "string" : undefined;
    if (type) give(call, type);
  }
}

export function prerewrite(file, text, tally) {
  const sf = ts.parse(file, text), edits = [];
  let random = false;
  const typed = new Set();
  walk(sf, node => {
    typedArray(node, sf, edits, typed, tally);
    if (ts.isPropertyAccessExpression(node) && textOf(node, sf) === "Math.random") {
      edits.push([startOf(node, sf), node.end, "seededRandom"]); count(tally, "Math.random seeded"); random = true;
    } else if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.operatorToken.kind)) {
      const equal = node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken;
      const other = nullish(node.right, sf) ? node.left : nullish(node.left, sf) ? node.right : undefined;
      if (other) {
        const x = textOf(other, sf);
        edits.push([startOf(node, sf), node.end, equal ? `(${x} === null || ${x} === undefined)` : `(${x} !== null && ${x} !== undefined)`]);
      } else edits.push([startOf(node.operatorToken, sf), node.operatorToken.end, equal ? "===" : "!=="]);
      count(tally, "==/!= -> strict");
    } else
    if (node.kind === ts.SyntaxKind.AnyKeyword) { edits.push([startOf(node, sf), node.end, "unknown"]); count(tally, "any->unknown"); }
    else if ((ts.isPropertySignatureDeclaration?.(node) || ts.isPropertyDeclaration(node)) && node.postfixToken?.kind === ts.SyntaxKind.QuestionToken && node.type) {
      edits.push([startOf(node.type, sf), startOf(node.type, sf), "("], [node.type.end, node.type.end, ") | undefined"]);
      count(tally, "optional |undefined");
    } else if (ts.isExportAssignment(node) && !node.isExportEquals && ts.isIdentifier(node.expression)) {
      edits.push([startOf(node, sf), node.end, `export { ${node.expression.text} as default };`]);
      count(tally, "export default name");
    }
  });
  text = apply(text, edits);
  return random ? `import { seededRandom } from "harness";\n` + text : text;
}

// ---- framework calls ----

const literalName = (node, sf) => ts.isStringLiteralLikeNode(node) ? node.text : textOf(node, sf);

function predicate(node, sf) {
  if (node === undefined) return [];
  if (ts.isStringLiteralLikeNode(node) || ts.isTemplateExpression(node)) return ["undefined", textOf(node, sf)];
  if (ts.isRegularExpressionLiteral(node)) return [`(e: unknown) => e instanceof Error && ${textOf(node, sf)}.test(e.message)`];
  if (ts.isIdentifier(node)) return node.text === "undefined" ? ["undefined"] : [`(e: unknown) => e instanceof ${node.text}`];
  if (ts.isNewExpression(node) && node.arguments?.length === 1) return [`(e: unknown) => e instanceof Error && e.message === ${textOf(node.arguments[0], sf)}`];
  return [textOf(node, sf)];
}

const unwrap = node => node && (ts.isAsExpression(node) || ts.isSatisfiesExpression?.(node)) ? unwrap(node.expression) : node;

/**
 * `test.each(rows)(name, (a, b) => …)`: a literal table gives one test per row, a named table a loop over it.
 * Undefined when the shape is another one.
 */
function expandEach(call, sf) {
  const table = unwrap(call.expression.arguments[0]);
  const [name, fn] = call.arguments;
  if (!table || !fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return undefined;
  const params = fn.parameters.map(p => ({
    name: textOf(p.name, sf), type: p.type ? ": " + textOf(p.type, sf) : "", rest: !!p.dotDotDotToken }));
  const body = ts.isBlock(fn.body) ? sf.text.slice(startOf(fn.body, sf) + 1, fn.body.end - 1) : textOf(fn.body, sf);
  const async = fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword) ? "async " : "";
  if (ts.isArrayLiteralExpression(table)) {
    return table.elements.map((element, i) => {
      const row = unwrap(element);
      const values = ts.isArrayLiteralExpression(row) ? row.elements.map(e => textOf(e, sf)) : [textOf(row, sf)];
      const binds = params.map((p, k) => `const ${p.name}${p.type} = ${p.rest ? "[" + values.slice(k).join(", ") + "]" : values[k] ?? "undefined"};`).join(" ");
      const title = JSON.stringify(`${literalName(name, sf)} #${i}`);
      return `it(${title}, ${async}() => { ${binds} {${body}\n} });`;
    }).join("\n");
  }
  if (params.length === 0) return undefined;
  let rows;
  if (ts.isIdentifier(table)) walk(sf, node => { if (ts.isVariableDeclaration(node) && textOf(node.name, sf) === table.text) rows = unwrap(node.initializer); });
  // A table that is computed: its rows are arrays when the last step maps to an array literal.
  const mapped = ts.isCallExpression(table) && table.arguments[0] && ts.isArrowFunction(table.arguments[0]) ? unwrap(table.arguments[0].body) : undefined;
  if (!rows && !mapped) return undefined;
  const first = mapped ?? (ts.isArrayLiteralExpression(rows) ? unwrap(rows.elements[0]) : undefined);
  if (!first) return undefined;
  const spread = ts.isArrayLiteralExpression(first);
  const bind = params[0].rest || (params.length === 1 && !spread) ? `const ${params[0].name} = __row;`
    : `const [${params.map(p => p.name).join(", ")}] = __row;`;
  return `for (const [__i, __row] of (${textOf(table, sf)}).entries()) {\n it(${textOf(name, sf)} + " #" + __i, ${async}() => { ${bind} {${body}\n} });\n}`;
}

/** Jest syntax -> the harness. Returns the text and the harness names it needs. */
export function jest(file, text, tally) {
  let sf = ts.parse(file, text);
  const edits = [];
  walk(sf, node => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (ts.isCallExpression(callee) && ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === "each") {
      const out = expandEach(node, sf);
      if (out === undefined) count(tally, "test.each not expanded");
      else { edits.push([startOf(node, sf), node.end, out]); count(tally, "test.each expanded"); }
    }
  });
  text = apply(text, edits);
  sf = ts.parse(file, text);
  const second = [];
  walk(sf, node => {
    if (!ts.isCallExpression(node)) return;
    const callee = node.expression;
    if (ts.isIdentifier(callee) && ["describe", "it", "test"].includes(callee.text)) {
      const name = node.arguments[0];
      if (name && ts.isIdentifier(name)) second.push([startOf(name, sf), name.end, JSON.stringify(name.text)]);
    }
    if (!ts.isPropertyAccessExpression(callee) || !/^toThrow(Error)?$/.test(callee.name.text)) return;
    let target = callee.expression, negated = false;
    if (ts.isPropertyAccessExpression(target) && target.name.text === "not") { target = target.expression; negated = true; }
    if (!ts.isCallExpression(target) || textOf(target.expression, sf) !== "expect") return;
    const fn = textOf(target.arguments[0], sf);
    const out = negated ? `expectNotThrows(${fn})` : `expectThrows(${[fn, ...predicate(node.arguments[0], sf)].join(", ")})`;
    second.push([startOf(node, sf), node.end, out]);
  });
  text = apply(text, second);
  const used = ["describe", "it", "test", "expect", "beforeEach", "afterEach", "expectThrows", "expectNotThrows"]
    .filter(n => new RegExp(`(^|[^.\\w])${n}\\s*\\(`, "m").test(text));
  return { text, used };
}

// ---- programs ----

/** Relative path of `to` as an import from `from`. */
export const specifier = (from, to) => {
  const path = posix.relative(posix.dirname(from), to).replace(/\.ts$/, ".js");
  return path.startsWith(".") ? path : "./" + path;
};

/**
 * The entry and everything it imports, with rewritten specifiers. `locate(from, spec)` names a file of the pinned tree,
 * null when the import cannot be had. `prepare(path, text)` rewrites one file.
 */
export function closure(entry, read, locate, prepare) {
  const files = new Map(), queue = [entry], missing = [];
  while (queue.length) {
    const path = queue.pop();
    if (files.has(path)) continue;
    let text = prepare(path, read(path));
    const sf = ts.parse("/" + path, text), edits = [];
    for (const node of sf.imports) {
      const to = locate(path, node.text);
      if (to === undefined) continue; // the runtime's own module
      if (to === null) { missing.push(node.text); continue; }
      edits.push([startOf(node, sf), node.end, JSON.stringify(specifier(path, to))]);
      if (to !== "harness.ts") queue.push(to);
    }
    files.set(path, apply(text, edits));
  }
  return { files, missing };
}

const OPTIONS = {
  strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, noImplicitReturns: true, noImplicitOverride: true,
  useDefineForClassFields: true, isolatedModules: true, verbatimModuleSyntax: true, types: [], noEmit: true,
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
};
const STUB = `declare module "lith:cli" { export function inspect(v: unknown): string; export function isDeepStrictEqual(a: unknown, b: unknown): boolean; }\n`;

/** Diagnostics of all programs at once: program i lives in /ext-virtual/i/. */
function diagnose(programs) {
  const virtual = { "/ext-virtual/stub.d.ts": STUB };
  for (const [i, p] of programs.entries()) for (const [path, text] of p.files) virtual[`/ext-virtual/${i}/${path}`] = text;
  using project = ts.createProgram(Object.keys(virtual), OPTIONS, { virtual });
  const found = [...project.program.getSyntacticDiagnostics(), ...project.program.getSemanticDiagnostics()];
  const out = new Map();
  for (const d of found) {
    const m = /^\/ext-virtual\/(\d+)\/(.*)$/.exec(d.fileName ?? "");
    if (!m) continue;
    const key = `${m[1]} ${m[2]}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ code: d.code, start: d.pos ?? d.start, end: d.end, text: d.text ?? String(d.messageText) });
  }
  return out;
}

const simple = node => ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node);
const bang = (node, sf) => textOf(node, sf).endsWith("!") ? [] :
  simple(node) ? [[node.end, node.end, "!"]] : [[startOf(node, sf), startOf(node, sf), "("], [node.end, node.end, ")!"]];

/** The edits that answer the diagnostics of one file. */
function repairs(path, text, diags, tally) {
  const sf = ts.parse("/" + path, text), edits = [], nodes = [];
  walk(sf, node => { if (node !== sf) nodes.push(node); });
  const parent = node => node.parent;
  for (const d of diags) {
    // TS2322 on a return statement covers the `return` keyword only.
    const at = nodes.filter(n => startOf(n, sf) === d.start && n.end === d.end).at(-1)
      ?? nodes.find(n => ts.isReturnStatement(n) && n.expression && startOf(n, sf) === d.start);
    if ([2531, 2532, 2533, 18047, 18048, 18049].includes(d.code)) {
      if (at) { edits.push(...bang(at, sf)); count(tally, "! possibly undefined"); }
    } else if ((d.code === 2322 || d.code === 2345) && /\bundefined\b/.test(d.text) && at) {
      let value = at;
      const up = parent(at);
      if (up && (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up) || ts.isPropertyDeclaration(up)) && up.name === at) value = up.initializer;
      else if (ts.isReturnStatement(at)) value = at.expression;
      else if (up && ts.isBinaryExpression(up) && up.left === at) value = up.right;
      if (up && ts.isShorthandPropertyAssignment(up)) edits.push([at.end, at.end, `: ${textOf(at, sf)}!`]);
      else if (value) edits.push(...bang(value, sf));
      count(tally, "! not assignable");
    } else if (d.code === 7030) {
      let fn;
      for (const n of nodes) if (n.body && ts.isBlock(n.body) && startOf(n, sf) <= d.start && n.end >= d.end) fn = n;
      if (!fn) continue;
      walk(fn.body, n => { if (ts.isReturnStatement(n) && !n.expression) edits.push([startOf(n, sf), n.end, "return undefined;"]); });
      const last = fn.body.statements.at(-1);
      if (!last || !ts.isReturnStatement(last)) edits.push([fn.body.end - 1, fn.body.end - 1, "\nreturn undefined;\n"]);
      count(tally, "return undefined");
    } else if (d.code === 1484 || d.code === 1485 || d.code === 1205) {
      edits.push([d.start, d.start, "type "]);
      count(tally, "import type");
    } else if (d.code === 4114 || d.code === 4116) {
      edits.push([d.start, d.start, "override "]);
      count(tally, "override");
    }
  }
  return edits;
}

/** The name of the test or step call a statement is, or undefined. */
function testCall(node, sf) {
  if (!ts.isExpressionStatement(node)) return undefined;
  let call = node.expression;
  if (ts.isAwaitExpression(call)) call = call.expression;
  if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !["it", "test", "step"].includes(call.expression.text)) return undefined;
  return { kind: call.expression.text === "step" ? "step" : "test", name: call.arguments[0] ? textOf(call.arguments[0], sf) : "?" };
}

/** The statement that is the innermost step or test around `pos`. */
export function testAround(path, text, pos) {
  const sf = ts.parse("/" + path, text);
  let found;
  walk(sf, node => {
    if (startOf(node, sf) > pos || node.end <= pos) return;
    const call = testCall(node, sf);
    if (call) found = { edit: [startOf(node, sf), node.end, ";"], ...call };
  });
  return found;
}

/**
 * What a test file declares, read from its text, before or after conversion. `cases`: the tests that have to run (it, test,
 * Deno.test, one per row of a table or per round of a loop around them). `sites`: the step calls. NaN when the text does
 * not say how often a loop goes round.
 */
export function units(path, text) {
  const sf = ts.parse("/" + path, text), tables = new Map(), objects = new Map();
  walk(sf, node => {
    if (!ts.isVariableDeclaration(node) || !node.initializer) return;
    const value = unwrap(node.initializer);
    if (ts.isArrayLiteralExpression(value)) tables.set(textOf(node.name, sf), value.elements);
    else if (ts.isObjectLiteralExpression(value)) objects.set(textOf(node.name, sf), value.properties);
  });
  const rounds = node => {
    let list = unwrap(node);
    if (ts.isCallExpression(list) && ts.isPropertyAccessExpression(list.expression)) {
      const { expression: of, name } = list.expression;
      if (textOf(of, sf) === "Object" && name.text === "entries") {
        const object = ts.isIdentifier(list.arguments[0]) ? objects.get(list.arguments[0].text) : undefined;
        return object && !object.some(p => ts.isSpreadAssignment(p)) ? object.length : NaN;
      }
      if (name.text === "entries" || name.text === "map") return rounds(of);
    }
    // [...Array(100).keys()]
    const spread = ts.isArrayLiteralExpression(list) && list.elements.length === 1 && ts.isSpreadElement(list.elements[0])
      && /^Array\((\d+)\)\.keys\(\)$/.exec(textOf(list.elements[0].expression, sf));
    if (spread) return Number(spread[1]);
    const elements = ts.isArrayLiteralExpression(list) ? list.elements : ts.isIdentifier(list) ? tables.get(list.text) : undefined;
    return elements && !elements.some(e => ts.isSpreadElement(e)) ? elements.length : NaN;
  };
  let cases = 0, sites = 0, declarations = 0;
  const visit = (node, times) => {
    if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) times = NaN;
    else if (ts.isForOfStatement(node)) times *= rounds(node.expression);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const each = ts.isCallExpression(callee) && ts.isPropertyAccessExpression(callee.expression) && callee.expression.name.text === "each";
      if ((ts.isPropertyAccessExpression(callee) && callee.name.text === "step") || (ts.isIdentifier(callee) && callee.text === "step")) sites++;
      if (each || (ts.isIdentifier(callee) && ["it", "test"].includes(callee.text)) || textOf(callee, sf) === "Deno.test") {
        cases += each ? times * rounds(callee.arguments[0]) : times;
        declarations++;
        // a test body registers nothing, so only its steps are of interest
        for (const a of node.arguments) walk(a, n => {
          if (ts.isCallExpression(n) && /(^|\.)step$/.test(textOf(n.expression, sf))) sites++;
        });
        return;
      }
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "forEach") times *= rounds(callee.expression);
    }
    node.forEachChild(child => { visit(child, times); });
  };
  visit(sf, 1);
  return { cases, sites, declarations };
}

/** `after` is `before` without some statements: what went with them, for one reason. */
export function dropped(path, before, after, reason) {
  const a = units(path, before), b = units(path, after);
  return { reason, cases: a.cases - b.cases, sites: a.sites - b.sites };
}

/** Makes the programs type check as far as the rules go; removes the tests that still do not. */
export function repair(programs, tally, onDrop = () => {}) {
  for (let pass = 0; pass < 6; pass++) {
    const diags = diagnose(programs);
    let changed = false;
    for (const [key, list] of diags) {
      const [i, path] = [Number(key.split(" ")[0]), key.slice(key.indexOf(" ") + 1)];
      const text = programs[i].files.get(path), next = apply(text, repairs(path, text, list, tally));
      if (next !== text) { programs[i].files.set(path, next); changed = true; }
    }
    if (!changed) break;
  }
  const left = diagnose(programs);
  for (const [key, list] of left) {
    const [i, path] = [Number(key.split(" ")[0]), key.slice(key.indexOf(" ") + 1)];
    const text = programs[i].files.get(path), removed = new Map();
    for (const d of list) {
      const found = testAround(path, text, d.start);
      if (found) {
        if (!removed.has(found.edit[0])) removed.set(found.edit[0], { ...found, code: d.code, why: `TS${d.code} ${d.text}` });
      } else count(tally, "left TS" + d.code);
    }
    // One at a time, from the end, so that each removal is counted alone and earlier positions stay.
    // A step inside a removed test goes with the test.
    const all = [...removed.values()];
    const outer = all.filter(x => !all.some(y => y !== x && y.edit[0] <= x.edit[0] && y.edit[1] >= x.edit[1]));
    let next = text;
    for (const found of outer.sort((a, b) => b.edit[0] - a.edit[0])) {
      const after = apply(next, [found.edit]);
      onDrop(i, path, next, after, found);
      count(tally, found.kind + " removed by TS" + found.code);
      next = after;
    }
    programs[i].files.set(path, next);
  }
}

/** main.ts and the harness around the files; the tree keeps its layout under src/ so that nothing collides. */
export function program(id, entry, files, checks) {
  const out = { "harness.ts": HARNESS, "main.ts": `import ${JSON.stringify(specifier("main.ts", entry))};\nimport { finish } from "./harness.js";\nawait finish();\n` };
  for (const [path, text] of files) out[path] = text;
  return { id, files: out, checks };
}

/** The first check the program reports is printed with another value. */
export const sabotage = c => ({ files: { "main.ts": c.files["main.ts"].replace("import { finish }", "import { corrupt, finish }").replace("await finish();", "corrupt();\nawait finish();") } });

let totals = { source: 0, converted: 0, skipped: {} };
export const accounting = () => totals;
export function resetAccounting() { totals = { source: 0, converted: 0, skipped: {} }; }
/** A test file that does not become a program. */
export function skipFile(id, found, why) {
  // Where the source does not say how often a loop goes round, a declaration counts once, and the reason says so.
  const known = Number.isSafeInteger(found.cases), cases = known ? found.cases : found.declarations;
  if (!known) why += " (declarations counted)";
  const n = cases + found.sites;
  console.log(`skipped ${id} (${cases} tests, ${found.sites} steps): ${why}`);
  totals.source += n;
  count(totals.skipped, why, n);
}

export function listFiles(dir, sub = "") {
  return readdirSync(join(dir, sub), { withFileTypes: true }).flatMap(e => {
    const path = sub ? `${sub}/${e.name}` : e.name;
    return e.isDirectory() ? listFiles(dir, path) : [path];
  });
}

// ---- TheAlgorithms ----

function build(entry, read, has, tally) {
  const locate = (from, spec) => {
    if (spec.startsWith("lith:")) return undefined;
    if (!spec.startsWith(".")) return null;
    const base = posix.join(posix.dirname(from), spec);
    return [base + ".ts", base + "/index.ts", base].find(p => p.endsWith(".ts") && has(p)) ?? null;
  };
  const prepare = (path, text) => {
    text = prerewrite("/" + path, text, tally);
    const framework = /(^|[^.\w])(describe|it|test|expect)\s*[(.]/m.test(text) && /\.test\.ts$/.test(path);
    if (!framework) return text;
    const j = jest("/" + path, text, tally);
    return `import { ${j.used.join(", ")} } from "harness";\n` + j.text;
  };
  return closure(entry, read, (from, spec) => spec === "harness" ? "harness.ts" : locate(from, spec), prepare);
}

export async function convert(dir, { limit }) {
  resetAccounting();
  const root = join(dir, "src"), tally = {};
  const read = path => readFileSync(join(root, path), "utf8");
  const tests = listFiles(root).filter(p => p.endsWith(".test.ts")).sort();
  const programs = [];
  for (const entry of tests) {
    if (programs.length >= limit) break;
    const { files, missing } = build(entry, read, p => existsSync(join(root, p)), tally);
    const id = entry.replace(/\.test\.ts$/, "").replace("/test/", "/"), source = units(entry, read(entry));
    if (missing.length) { skipFile(id, source, "import " + missing.join(" ")); continue; }
    if (!Number.isSafeInteger(source.cases)) { skipFile(id, source, "the source does not say how many tests it has"); continue; }
    programs.push({ id, entry, files, source, drops: [] });
  }
  return finishAll(programs, tally, tests.length);
}

/** Type repair, the per-file test accounting, and the program around each file set. */
export function finishAll(programs, tally, testFiles) {
  const harnessed = programs.map(p => ({ files: new Map([...p.files, ["harness.ts", HARNESS]]) }));
  repair(harnessed, tally, (i, path, before, after, found) => {
    const p = programs[i];
    console.log(`dropped ${p.id}: ${found.kind} ${found.name}: ${found.why.slice(0, 200)}`);
    if (path === p.entry) p.drops.push(dropped(path, before, after, "type error TS" + found.code));
  });
  const out = [];
  for (const [i, p] of programs.entries()) {
    harnessed[i].files.delete("harness.ts");
    const emitted = units(p.entry, harnessed[i].files.get(p.entry));
    const lost = key => p.source[key] - emitted[key] - p.drops.reduce((n, d) => n + d[key], 0);
    if (lost("cases") !== 0 || lost("sites") !== 0) throw Error(`${p.id}: the converter lost ${lost("cases")} tests and ${lost("sites")} steps`);
    const checks = p.source.cases - p.drops.reduce((n, d) => n + d.cases, 0);
    totals.source += p.source.cases + p.source.sites;
    for (const d of p.drops) count(totals.skipped, d.reason, d.cases + d.sites);
    console.log(`count ${p.id}: tests ${p.source.cases} -> ${checks}, steps ${p.source.sites} -> ${emitted.sites}`);
    if (checks === 0) { count(totals.skipped, "no test left", emitted.sites); continue; }
    totals.converted += emitted.cases + emitted.sites;
    out.push(program(p.id, p.entry, harnessed[i].files, checks));
  }
  console.log("converter:", JSON.stringify({ testFiles, programs: out.length, accounting: totals, rules: tally }));
  return out;
}

export function selfTest() {
  const tally = {};
  const j = jest("/t.ts", `test.each([[1, 2]])("n", (a, b) => { expect(a).toBe(b) });\nit("t", () => expect(() => f()).toThrow(RangeError));\n`, tally);
  if (!j.text.includes(`it("n #0"`) || !j.text.includes("const b = 2;") || !j.text.includes("expectThrows(() => f(), (e: unknown) => e instanceof RangeError)")) throw Error("jest rewrite: " + j.text);
  if (prerewrite("/p.ts", "let a: any; interface I { x?: number }\n", tally) !== "let a: unknown; interface I { x?: (number) | undefined }\n") throw Error("prerewrite");
  const p = [{ files: new Map([["a.ts", "export function f(a: number[]): number { return a[0]; }\n"]]) }];
  repair(p, tally);
  if (!p[0].files.get("a.ts").includes("a[0]!")) throw Error("repair: " + p[0].files.get("a.ts"));
  if (prerewrite("/p.ts", "a != 1; b == null;\n", tally) !== "a !== 1; (b === null || b === undefined);\n") throw Error("strict equality");
  const table = jest("/t.test.ts", `const c = [[1, 2]];\ntest.each(c)("n", (a, b) => { expect(a).toBe(b) });\n`, tally);
  if (!table.text.includes("for (const [__i, __row] of (c).entries())") || !table.text.includes("const [a, b] = __row;")) throw Error("named table: " + table.text);
  const bad = [{ files: new Map([["t.ts", `function it(n: string, f: () => void): void { f(); }\nit("a", () => { const n: number = "x"; });\nit("b", () => {});\n`]]) }];
  const lost = [];
  repair(bad, {}, (_, path, before, after, found) => lost.push(found.name + " " + dropped(path, before, after, "x").cases));
  if (lost.join() !== '"a" 1' || units("t.ts", bad[0].files.get("t.ts")).cases !== 1) throw Error("a test with a type error: " + lost);
  const found = units("t.ts", `const c = [1, 2];\ndescribe("d", () => { it("a", async () => { await t.step("s", f); }); test.each(c)("b", f); for (const x of c) it("e", f); });\n`);
  if (found.cases !== 5 || found.sites !== 1) throw Error("units: " + JSON.stringify(found));
  const computed = units("t.ts", `const o = { a: 1, b: 2 };\nfor (const [k, v] of Object.entries(o)) it(k, f);\ntest.each([...Array(3).keys()].map((i) => [i]))("g", f);\n`);
  if (computed.cases !== 5) throw Error("computed rounds: " + computed.cases);
  if (prerewrite("/p.ts", "const a: number[] = new Array(n); b = Array(n).fill(false);\n", {}) !== "const a: number[] = new Array<number>(n); b = Array<boolean>(n).fill(false);\n") throw Error("typed Array");
  const { missing } = closure("a.ts", () => `import x from "nowhere";\n`, () => null, (_, t) => t);
  if (missing[0] !== "nowhere") throw Error("a missing import was accepted");
}

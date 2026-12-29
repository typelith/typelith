// Node-API conformance tests (C addons): the addons are compiled from upstream C, the JavaScript tests are rewritten by hand
// into typed programs that print what each assertion looked at. Node's run of the same program is the expectation.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const source = (dir, path) => readFileSync(join(dir, "cts/tests/js-native-api", path), "utf8");

/** One .node file per test directory of upstream; ADDON_NAME is what its CMake file passes. */
function build(dir, name, files) {
  const tests = join(dir, "cts/tests/js-native-api"), out = join(dir, "build", name + ".node");
  mkdirSync(join(dir, "build"), { recursive: true });
  execFileSync("cc", ["-shared", "-fPIC", "-w", `-DADDON_NAME=${name}`, "-I", join(dir, "cts/include"),
    "-o", out, ...files.map(f => join(tests, name, f))], { stdio: "inherit" });
  return out;
}

/** Calls of `assert…(` in a piece of upstream JavaScript. */
export const asserts = text => [...text.matchAll(/\bassert(?:\.\w+)?\(/g)].length;
const block = (text, from, to) => {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw Error(`upstream text not found: ${from}`);
  return text.slice(start, end + to.length);
};

const program = (path, type, body) => `import { dlopen } from "lith:ffi";
${type}
const addon = dlopen<Addon>(${JSON.stringify(path)});
let checks = 0;
function caught(e: unknown): string { return e instanceof Error ? e.name + ": " + e.message : "not an Error: " + typeof e; }
// One check that throws costs its own line only.
function check(label: string, value: () => string): void {
  let out = "";
  try { out = value(); } catch (e) { out = "threw " + caught(e); }
  console.log(label + " " + out);
  checks++;
}
${body}
console.log("checks " + checks);
`;

// Each case: the upstream test files, the C files, how many assertions the upstream has (`total`), the ones that cannot be
// written (`skip`), the program, and one value to change for --sabotage.
const cases = [
  { id: "function-arguments", addon: "2_function_arguments", c: ["2_function_arguments.c"], tests: ["test.js"], skip: {},
    type: `interface Addon { add(a: number, b: number): number }`,
    body: () => `const { add } = addon;
check("typeof", () => typeof add);
check("add", () => String(add(3, 5)));`,
    broken: ["add(3, 5)", "add(3, 6)"] },
  { id: "callbacks", addon: "3_callbacks", c: ["3_callbacks.c"], tests: ["test.js"],
    // testRecv is one assertion site run for seven receivers.
    total: t => asserts(t) - 1 + [...t.matchAll(/^testRecv\(/gm)].length,
    skip: { "a callback that looks at its receiver (`this`)": 2 },
    type: `type Receiver = number | boolean | string | null | undefined;
interface Addon { RunCallback(cb: (msg: string) => void): void; RunCallbackWithRecv(cb: () => void, recv: Receiver): void }`,
    body: () => `check("msg", () => {
  let got = "not called";
  addon.RunCallback((msg: string): void => { got = msg; });
  return got;
});
const receivers: Receiver[] = [undefined, null, 5, true, "Hello"];
for (const recv of receivers) {
  check("recv " + String(recv), () => {
    let calls = 0;
    addon.RunCallbackWithRecv((): void => { calls++; }, recv);
    return "calls " + String(calls);
  });
}`,
    broken: ["calls++;", "calls += 2;"] },
  { id: "object-factory", addon: "4_object_factory", c: ["4_object_factory.c"], tests: ["test.js"], skip: {},
    type: `interface Made { msg: string }
type Addon = (name: string) => Made;`,
    body: () => `check("msg", () => addon("hello").msg + " " + addon("world").msg);`,
    broken: [`addon("world")`, `addon("worlds")`] },
  { id: "define-class-null", addon: "test_constructor", c: ["test_constructor.c", "test_null.c"], tests: ["test_null.js"], skip: {},
    type: `interface Result { envIsNull: string; nameIsNull: string; lengthIsZero: string; nativeSideIsNull: string; dataIsNull: string; propsLengthIsZero: string; propsIsNull: string; resultIsNull: string }
interface Addon { new (): { echo(s: string): string }; testNull: { testDefineClass(): Result } }`,
    body: () => `check("testDefineClass", () => {
  const r = addon.testNull.testDefineClass();
  return [r.envIsNull, r.nameIsNull, r.lengthIsZero, r.nativeSideIsNull, r.dataIsNull, r.propsLengthIsZero, r.propsIsNull, r.resultIsNull].join("|");
});`,
    broken: ["r.envIsNull,", "r.envIsNull + \"x\","] },
  { id: "define-class", addon: "test_constructor", c: ["test_constructor.c", "test_null.c"], tests: ["test.js"],
    skip: { "not written: assigning a property or calling a setter, and what reads back after it": 9, "not written: enumeration with for-in": 8 },
    type: `interface Defined { envIsNull: string; nameIsNull: string; cbIsNull: string; cbDataIsNull: string; propertiesIsNull: string; resultIsNull: string }
interface Made { echo(s: string): string; readonly hiddenValue: number; readonly staticReadonlyAccessor1?: number }
interface Addon { new (): Made; readonly staticReadonlyAccessor1: number; TestDefineClass(): Defined }`,
    body: () => `check("echo", () => new addon().echo("hello"));
check("hiddenValue", () => String(new addon().hiddenValue));
check("static", () => String(addon.staticReadonlyAccessor1));
check("static on an instance", () => String(new addon().staticReadonlyAccessor1));
check("TestDefineClass", () => {
  const r = addon.TestDefineClass();
  return [r.envIsNull, r.nameIsNull, r.cbIsNull, r.cbDataIsNull, r.propertiesIsNull, r.resultIsNull].join("|");
});`,
    broken: [`echo("hello")`, `echo("hellp")`] },
  { id: "number", addon: "test_number", c: ["test_number.c", "test_null.c"], tests: ["test.js"], skip: {},
    total: t => [...t.matchAll(/^test(?:Number|Uint32|Int32|Int64)\(/gm)].length,
    type: `interface Addon { Test(n: number): number; TestUint32Truncation(n: number): number; TestInt32Truncation(n: number): number; TestInt64Truncation(n: number): number }`,
    body: dir => {
      const calls = [...source(dir, "test_number/test.js").matchAll(/^test(Number|Uint32|Int32|Int64)\(([\s\S]*?)\);$/gm)];
      const method = { Number: "Test", Uint32: "TestUint32Truncation", Int32: "TestInt32Truncation", Int64: "TestInt64Truncation" };
      const prelude = `const RANGEERROR_POSITIVE = Math.pow(2, 63);
const RANGEERROR_NEGATIVE = -Math.pow(2, 63);
function show(x: number): string { return Object.is(x, -0) ? "-0" : String(x); }
`;
      return prelude + calls.map((m, i) => {
        // the first argument is the input; a second one is upstream's expected value, which Node's run stands for
        let depth = 0, end = m[2].length;
        for (let at = 0; at < m[2].length; at++) {
          if (m[2][at] === "(") depth++;
          else if (m[2][at] === ")") depth--;
          else if (m[2][at] === "," && depth === 0) { end = at; break; }
        }
        return `check("${i} ${m[1]}", () => show(addon.${method[m[1]]}(${m[2].slice(0, end).trim()})));`;
      }).join("\n");
    },
    broken: ["addon.Test(1)", "addon.Test(2)"] },
  { id: "number-null", addon: "test_number", c: ["test_number.c", "test_null.c"], tests: ["test_null.js"], skip: {},
    total: t => asserts(t) * block(t, "[ 'Double'", "]").split(",").length,
    type: `interface Created { envIsNull: string; resultIsNull: string }
interface Got { envIsNull: string; resultIsNull: string; valueIsNull: string }
interface Addon { testNull: {
  createDouble(): Created; createInt32(): Created; createUint32(): Created; createInt64(): Created;
  getValueDouble(): Got; getValueInt32(): Got; getValueUint32(): Got; getValueInt64(): Got } }`,
    body: () => "const t = addon.testNull;\n" + ["Double", "Int32", "Uint32", "Int64"].flatMap(n => [
      `check("create${n}", () => { const r = t.create${n}(); return r.envIsNull + "|" + r.resultIsNull; });`,
      `check("getValue${n}", () => { const r = t.getValue${n}(); return r.envIsNull + "|" + r.resultIsNull + "|" + r.valueIsNull; });`]).join("\n"),
    broken: ["r.envIsNull +", "r.envIsNull + \"x\" +"] },
  { id: "promise", addon: "test_promise", c: ["test_promise.c"], tests: ["test.js"],
    skip: { "isPromise({}): a type without members cannot cross": 1 },
    type: `type Value = Promise<string> | number | string | null | undefined;
interface Addon { createPromise(): Promise<string | number | undefined>; concludeCurrentPromise(v: Value, resolve: boolean): void; isPromise(v: Value | Promise<number>): boolean }`,
    body: () => `async function later(label: string, value: () => Promise<string>): Promise<void> {
  let out = "";
  try { out = await value(); } catch (e) { out = "threw " + caught(e); }
  console.log(label + " " + out);
  checks++;
}
await later("resolved", async () => {
  const p = addon.createPromise();
  addon.concludeCurrentPromise(42, true);
  return String(await p);
});
await later("rejected", async () => {
  const p = addon.createPromise();
  addon.concludeCurrentPromise("It's not you, it's me.", false);
  try { await p; return "not rejected"; } catch (e) { return String(e); }
});
await later("chained", async () => {
  const p = addon.createPromise();
  addon.concludeCurrentPromise(Promise.resolve("chained answer"), true);
  return String(await p);
});
await later("isPromise own", async () => {
  const p = addon.createPromise();
  const is = addon.isPromise(p);
  addon.concludeCurrentPromise(undefined, true);
  await p;
  return String(is);
});
const rejected: Promise<number> = Promise.reject(-1);
check("isPromise rejected", () => String(addon.isPromise(rejected)));
await later("reason", async () => {
  try { await rejected; return "not rejected"; } catch (e) { return String(e); }
});
for (const v of [2.4, "I promise!", undefined, null] as Value[]) check("isPromise " + String(v), () => String(addon.isPromise(v)));`,
    broken: ["(42, true)", "(43, true)"] },
  { id: "string", addon: "test_string", c: ["test_string.c", "test_null.c"], tests: ["test.js"], skip: {},
    total: t => {
      const latin = block(t, "function testLatin1Cases", "\n}\n"), uni = block(t, "function testUnicodeCases", "\n}\n");
      // Both helpers have their unconditional assertions first and the ones for a non-empty string in one `if`.
      const per = body => { const [always, filled = ""] = body.split("if (str !== '')"); return [asserts(always), asserts(filled)]; };
      const [a1, f1] = per(latin), [a2, f2] = per(uni);
      const ascii = block(t, "const asciiCases", "];").split("\n").slice(1, -1).filter(l => l.trim());
      const n = name => [...block(t, `const ${name}`, "\n];").matchAll(/\bstr: /g)].length;
      const filled = ascii.filter(l => l.trim() !== "'',").length;
      return (a1 + a2) * ascii.length + (f1 + f2) * filled + (a1 + f1 + a2 + f2) * n("latin1Cases") + (a2 + f2) * n("unicodeCases") +
        [...t.matchAll(/^assert\.throws\(/gm)].length;
    },
    type: `interface Addon {
  TestLatin1(s: string): string; TestLatin1AutoLength(s: string): string; Latin1Length(s: string): number; TestLatin1Insufficient(s: string): string;
  TestUtf8(s: string): string; TestUtf16(s: string): string; TestUtf8AutoLength(s: string): string; TestUtf16AutoLength(s: string): string;
  Utf8Length(s: string): number; Utf16Length(s: string): number; TestUtf8Insufficient(s: string): string; TestUtf16Insufficient(s: string): string;
  TestLargeUtf8(): void; TestLargeLatin1(): void; TestLargeUtf16(): void; TestMemoryCorruption(s: string): void }`,
    body: dir => {
      const t = source(dir, "test_string/test.js");
      const list = name => block(t, `const ${name} = [`, "\n];").replace(`const ${name}`, `const ${name}: ${name === "asciiCases" ? "string" : "Case"}[]`);
      return `interface Case { str: string; utf8Length: number; utf8InsufficientIdx: number }
// code units in hex: a lone surrogate or a control character shows
function units(s: string): string { let out = ""; for (let i = 0; i < s.length; i++) out += s.charCodeAt(i).toString(16) + "."; return out; }
function latin(str: string): void {
  check("latin1", () => units(addon.TestLatin1(str)));
  check("latin1auto", () => units(addon.TestLatin1AutoLength(str)));
  check("latin1len", () => String(addon.Latin1Length(str)));
  if (str !== "") check("latin1short", () => units(addon.TestLatin1Insufficient(str)));
}
function unicode(str: string): void {
  check("utf8", () => units(addon.TestUtf8(str)));
  check("utf16", () => units(addon.TestUtf16(str)));
  check("utf8auto", () => units(addon.TestUtf8AutoLength(str)));
  check("utf16auto", () => units(addon.TestUtf16AutoLength(str)));
  check("utf8len", () => String(addon.Utf8Length(str)));
  check("utf16len", () => String(addon.Utf16Length(str)));
  if (str !== "") {
    check("utf8short", () => units(addon.TestUtf8Insufficient(str)));
    check("utf16short", () => units(addon.TestUtf16Insufficient(str)));
  }
}
${list("asciiCases")}
${list("latin1Cases")}
${list("unicodeCases")}
for (const s of asciiCases) latin(s);
for (const s of asciiCases) unicode(s);
for (const c of latin1Cases) latin(c.str);
for (const c of latin1Cases) unicode(c.str);
for (const c of unicodeCases) unicode(c.str);
check("large utf8", () => { addon.TestLargeUtf8(); return "no throw"; });
check("large latin1", () => { addon.TestLargeLatin1(); return "no throw"; });
check("large utf16", () => { addon.TestLargeUtf16(); return "no throw"; });
try { addon.TestMemoryCorruption(" ".repeat(64 * 1024)); } catch (e) { console.log("corruption threw " + caught(e)); }`;
    },
    broken: ["'hello world',", "'hello worle',"] },
  { id: "string-null", addon: "test_string", c: ["test_string.c", "test_null.c"], tests: ["test_null.js"], skip: {},
    type: `interface Result { envIsNull: string; stringIsNullNonZeroLength: string; stringIsNullZeroLength: string; resultIsNull: string }
interface Addon { testNull: { test_create_latin1(): Result; test_create_utf8(): Result; test_create_utf16(): Result } }`,
    body: () => `function show(r: Result): string { return [r.envIsNull, r.stringIsNullNonZeroLength, r.stringIsNullZeroLength, r.resultIsNull].join("|"); }
check("latin1", () => show(addon.testNull.test_create_latin1()));
check("utf8", () => show(addon.testNull.test_create_utf8()));
check("utf16", () => show(addon.testNull.test_create_utf16()));`,
    broken: ["r.envIsNull,", "r.envIsNull + \"x\","] },
  { id: "reference-double-free", addon: "test_reference_double_free", c: ["test_reference_double_free.c"], tests: ["test.js", "test_wrap.js"], skip: {},
    // Upstream asserts nothing: each of its two files is one check, that the process gets past it.
    total: () => 1,
    type: `interface Held { tag?: number }
interface Addon { MyObject: new (remove: boolean) => Held; deleteImmediately(o: Held): void }`,
    body: () => `check("construct", () => {
  new addon.MyObject(true);
  new addon.MyObject(false);
  return "survived";
});
check("remove wrap", () => {
  const plain: Held = {};
  addon.deleteImmediately(plain);
  return "removed";
});`,
    broken: [`return "removed";`, `return "removal";`] },
  { id: "handle-scope", addon: "test_handle_scope", c: ["test_handle_scope.c"], tests: ["test.js"], skip: {},
    type: `interface Held { tag?: number }
interface Addon { NewScope(): void; NewScopeEscape(): Held; NewScopeEscapeTwice(): void; NewScopeWithException(f: () => void): void }`,
    body: () => `check("escape", () => {
  addon.NewScope();
  const kind = typeof addon.NewScopeEscape();
  addon.NewScopeEscapeTwice();
  return kind;
});
check("exception", () => { addon.NewScopeWithException((): void => { throw new RangeError("boom"); }); return "no throw"; });`,
    broken: [`RangeError("boom")`, `RangeError("boon")`] },
  { id: "function", addon: "test_function", c: ["test_function.c"], tests: ["test.js"],
    skip: { "a function finalizer after gc()": 1 },
    type: `interface Params { envIsNull: string; nameIsNull: string; cbIsNull: string; resultIsNull: string }
interface Addon {
  TestCall(f: (input: number) => number | null, input?: number): number | null;
  TestName: { (): void; readonly name: string }; TestNameShort: { (): void; readonly name: string };
  TestCreateFunctionParameters(): Params; TestBadReturnExceptionPending(): void }`,
    body: () => `function func3(input: number): number { return input + 1; }
check("func1", () => String(addon.TestCall((): number => 1)));
check("func2", () => String(addon.TestCall((): null => null)));
check("func3", () => String(addon.TestCall(func3, 1)));
check("func4", () => String(addon.TestCall((input: number): number => func3(input), 1)));
check("name", () => addon.TestName.name);
check("short name", () => addon.TestNameShort.name);
check("parameters", () => {
  const p = addon.TestCreateFunctionParameters();
  return [p.envIsNull, p.nameIsNull, p.cbIsNull, p.resultIsNull].join("|");
});
check("pending", () => { addon.TestBadReturnExceptionPending(); return "no throw"; });`,
    broken: ["func3, 1)", "func3, 2)"] },
];

let tally = { source: 0, converted: 0, skipped: {} };

/** Assertions of one case: what upstream has, and what is left after the skips. */
function counted(c, texts) {
  const total = c.total ? texts.reduce((a, t) => a + c.total(t), 0) : texts.reduce((a, t) => a + asserts(t), 0);
  const skipped = Object.values(c.skip).reduce((a, b) => a + b, 0);
  // Upstream of reference-double-free has no assertion, its total is one per file.
  return { total, checks: total - skipped, skip: c.skip };
}

export function convert(dir, { limit }) {
  tally = { source: 0, converted: 0, skipped: {} };
  return cases.slice(0, limit).map(c => {
    const { total, checks, skip } = counted(c, c.tests.map(t => source(dir, `${c.addon}/${t}`)));
    tally.source += total;
    tally.converted += checks;
    for (const [reason, n] of Object.entries(skip)) tally.skipped[reason] = (tally.skipped[reason] ?? 0) + n;
    const path = build(dir, c.addon, c.c);
    return { id: c.id, checks, files: { "main.ts": program(path, c.type, c.body(dir)) } };
  });
}

export const accounting = () => tally;

export function sabotage(p) {
  const [from, to] = cases.find(c => c.id === p.id).broken;
  const text = p.files["main.ts"];
  if (!text.includes(from)) throw Error(`${p.id}: nothing to break: ${from}`);
  return { files: { "main.ts": text.replace(from, to) } };
}

export function selfTest() {
  if (asserts("assert(a); assert.strictEqual(b, c); assertion(d)") !== 2) throw Error("node-api assertion count");
  if (counted({ skip: { why: 1 } }, ["assert(a); assert(b)"]).checks !== 1) throw Error("node-api skip count");
  let refused = false;
  try { sabotage({ id: "function-arguments", files: { "main.ts": "nothing" } }); } catch { refused = true; }
  if (!refused) throw Error("node-api sabotage accepted a program it cannot break");
}

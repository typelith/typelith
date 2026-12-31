// lith:quickjs in a program (packages/compiler/test/e2e-quickjs.test.mjs). Prints what is wrong, then the number of checks.
import { QuickJS, QuickJSLimitError } from "lith:quickjs";
import { thirdPartyNotices } from "lith:process";
import { Worker } from "lith:worker";

let checks = 0, wrong = 0;
function same(name: string, got: unknown, want: unknown): void {
  checks++;
  const a = JSON.stringify(got) ?? "undefined", b = JSON.stringify(want) ?? "undefined";
  if (a === b) return;
  wrong++;
  console.log(`${name}: got ${a}, want ${b}`);
}
function thrown(f: () => unknown): string {
  try {
    return "returned " + JSON.stringify(f());
  } catch (error) {
    return String(error);
  }
}
async function rejected(f: () => Promise<unknown>): Promise<string> {
  try {
    return "resolved " + JSON.stringify(await f());
  } catch (error) {
    return String(error);
  }
}
const sleep = (ms: number): Promise<void> => new Promise<void>(resolve => { setTimeout(resolve, ms); });

interface User { name: string; age: number; tags: string[]; note?: string }
interface Tree { value: number; children: Tree[] }
type Shape = { kind: "circle"; r: number } | null | string | number[];

function values(js: QuickJS): void {
  same("number", js.evaluate<number>("1 + 2"), 3);
  same("NaN", Number.isNaN(js.evaluate<number>("NaN")), true);
  same("-0", Object.is(js.evaluate<number>("-0"), -0), true);
  same("string", js.evaluate<string>("'a' + 'b'"), "ab");
  same("empty string", js.evaluate<string>("''"), "");
  same("unicode", js.evaluate<string>("'héllo 日本 \\u{1f600}'"), "héllo 日本 \u{1f600}");
  same("lone surrogate", js.evaluate<string>("'\\ud800x'").charCodeAt(0), 0xd800);
  js.set("text", "日本 \ud800 \u{1f600} \0 end");
  same("unicode in", js.evaluate<boolean>("text === '日本 \\ud800 \\u{1f600} \\0 end'"), true);
  same("boolean", [js.evaluate<boolean>("1 < 2"), js.evaluate<boolean>("1 > 2")], [true, false]);
  same("void", js.evaluate<void>("42"), undefined);
  same("null", js.evaluate<string | null>("null"), null);
  same("undefined", js.evaluate<number | undefined>("undefined"), undefined);
  same("array", js.evaluate<number[][]>("[[1, 2], [], [3]]"), [[1, 2], [], [3]]);
  same("object", js.evaluate<User>("({ name: 'a', age: 1, tags: ['x'], more: 1 })"), { name: "a", age: 1, tags: ["x"] });
  same("optional field", js.evaluate<User>("({ name: 'a', age: 1, tags: [], note: 'n' })"), { name: "a", age: 1, tags: [], note: "n" });
  same("record", js.evaluate<Record<string, number>>("({ b: 1, a: 2 })"), { b: 1, a: 2 });
  same("recursive", js.evaluate<Tree>("({ value: 1, children: [{ value: 2, children: [] }] })"), { value: 1, children: [{ value: 2, children: [] }] });
  same("union", [js.evaluate<Shape>("({ kind: 'circle', r: 2 })"), js.evaluate<Shape>("null"), js.evaluate<Shape>("'s'"), js.evaluate<Shape>("[1]")],
    [{ kind: "circle", r: 2 }, null, "s", [1]]);
  same("literals", js.evaluate<"on" | "off" | 3>("'off'"), "off");
  same("bytes", [...js.evaluate<Uint8Array>("new Uint8Array([1, 2, 255]).subarray(1)")], [2, 255]);
  js.set("bytes", new Uint8Array([9, 8, 7]).subarray(1));
  same("bytes in", js.evaluate<number[]>("[bytes.length, bytes[0], bytes[1]]"), [2, 8, 7]);
  same("unknown", js.evaluate("({ a: [1, 'x', null, undefined, true], b: { c: 1.5 } })"), { a: [1, "x", null, undefined, true], b: { c: 1.5 } });
  const user: User = { name: "Ada", age: 36, tags: ["math"] };
  js.set("user", user);
  same("a copy goes in", js.evaluate<string>("user.age++; user.tags.push('y'); JSON.stringify(user)"), '{"name":"Ada","age":37,"tags":["math","y"]}');
  same("the original stays", user, { name: "Ada", age: 36, tags: ["math"] });
  js.set("shape", "s" as Shape);
  js.set("optional", {} as { a?: number });
  same("only optional fields", js.evaluate<string>("JSON.stringify(optional)"), "{}");
  same("union in", js.evaluate<string>("typeof shape"), "string");
}

function refusals(js: QuickJS): void {
  same("not a number", thrown(() => js.evaluate<number>("'1'")), "TypeError: QuickJS: expected number, got string");
  same("not a string", thrown(() => js.evaluate<string>("1")), "TypeError: QuickJS: expected string, got number");
  same("not a boolean", thrown(() => js.evaluate<boolean>("0")), "TypeError: QuickJS: expected boolean, got number");
  same("a wrong field", thrown(() => js.evaluate<User>("({ name: 'a', age: '1', tags: [] })")), "TypeError: QuickJS: expected number, got string");
  same("a missing field", thrown(() => js.evaluate<User>("({ name: 'a' })")), "TypeError: QuickJS: expected number, got undefined");
  same("a wrong element", thrown(() => js.evaluate<string[]>("['a', 1]")), "TypeError: QuickJS: expected string, got number");
  same("not an array", thrown(() => js.evaluate<string[]>("({ length: 1 })")), "TypeError: QuickJS: expected array, got object");
  same("no member of the union", thrown(() => js.evaluate<string | null>("1")), "TypeError: QuickJS: expected string | null, got number");
  same("another literal", thrown(() => js.evaluate<"on" | "off">("'of'")), 'TypeError: QuickJS: expected "on" | "off", got "of"');
  same("a function as data", thrown(() => js.evaluate("() => 1")), "TypeError: QuickJS: expected plain data, because no type is declared, got function");
  same("bigint", thrown(() => js.evaluate("1n")), "TypeError: QuickJS: expected plain data, because no type is declared, got bigint");
}

interface Api {
  add(a: number, b: number): number;
  each(count: number, f: (i: number) => void): void;
  greet(name: string, title?: string): string;
  keep(f: (s: string) => string): void;
  fail(message: string): number;
}

function functions(js: QuickJS): void {
  const add = js.evaluate<(a: number, b: number) => number>("(a, b) => a + b");
  same("a function of JavaScript", add(1, 2), 3);
  same("a wrong result", thrown(() => js.evaluate<() => number>("() => 'x'")()), "TypeError: QuickJS: expected number, got string");
  let kept: ((s: string) => string) | undefined, boom: Error | undefined;
  const api: Api = {
    add: (a, b) => a + b,
    each: (count, f) => { for (let i = 0; i < count; i++) f(i); },
    greet: (name, title) => (title === undefined ? "" : title + " ") + name,
    keep: f => { kept = f; },
    fail: message => { throw boom = new RangeError(message); },
  };
  js.set("api", api);
  same("a function of the program", js.evaluate<number>("api.add(20, 22)"), 42);
  same("a wrong argument", js.evaluate<string>("try { api.add('1', 2) } catch (e) { e.name + ': ' + e.message }"), "TypeError: QuickJS: expected number, got string");
  same("a missing argument", js.evaluate<string>("try { api.add(1) } catch (e) { e.message }"), "QuickJS: expected number, got undefined");
  same("more arguments", js.evaluate<number>("api.add(1, 2, 3)"), 3);
  same("an optional argument", js.evaluate<string[]>("[api.greet('A'), api.greet('A', 'Dr')]"), ["A", "Dr A"]);
  same("nested callbacks", js.evaluate<number>("let sum = 0; api.each(5, i => { sum += i }); sum"), 10);
  js.evaluate<void>("api.keep(s => s + '!')");
  same("a callback that was kept", kept!("later"), "later!");

  same("identity of a function of JavaScript", js.evaluate<boolean>("const f = s => s; api.keep(f); true"), true);
  const first = kept;
  js.evaluate<void>("api.keep(f)");
  same("  the same again", kept === first, true);
  const isF = js.evaluate<(g: (s: string) => string) => boolean>("g => g === f");
  same("  and back", isF(kept!), true);
  const mine = (s: string): string => s;
  const round = js.evaluate<(g: (s: string) => string) => (s: string) => string>("g => (globalThis.last === undefined || globalThis.last === g) && (globalThis.last = g)");
  same("identity of a function of the program", round(mine) === mine && round(mine) === mine, true);

  const counter = js.evaluate<{ value: number; inc(by: number): number }>("({ value: 1, inc(by) { return this.value += by } })");
  same("a method keeps its object", [counter.inc(1), counter.inc(5)], [2, 7]);

  same("JavaScript catches", js.evaluate<string>("try { api.fail('from the program') } catch (e) { (e instanceof RangeError) + ' ' + e.message }"), "true from the program");
  let through: unknown;
  try {
    js.evaluate<void>("api.fail('through')");
  } catch (error) {
    through = error;
  }
  same("the same error comes out again", through !== undefined && through === boom, true);
  let error: unknown;
  try {
    js.evaluate<void>("function inner() { null.x }\ninner()", { filename: "rule.js" });
  } catch (e) {
    error = e;
  }
  same("an error of JavaScript", error instanceof TypeError, true);
  same("  its stack", /rule\.js:1/.test((error as Error).stack ?? ""), true);
  same("a value is thrown", thrown(() => js.evaluate<void>("throw 'text'")), "text");
  same("a syntax error", thrown(() => js.evaluate<void>("let let")).startsWith("SyntaxError: "), true);
  same("a getter that throws", thrown(() => js.evaluate<User>("({ get name() { throw new RangeError('get') } })")), "RangeError: get");

  const down = js.evaluate<(n: number, f: (n: number) => number) => number>("(n, f) => n === 0 ? 0 : f(n - 1) + 1");
  const back = (n: number): number => down(n, back);
  same("both sides call each other", down(50, back), 50);
  same("  without an end", /RangeError|InternalError/.test(thrown(() => js.evaluate<void>("api.each(1, function g(i) { api.each(1, g) })"))), true);
  same("JavaScript without an end", /RangeError|InternalError/.test(thrown(() => js.evaluate<void>("(function f() { f() })()"))), true);
  same("the engine still works", js.evaluate<number>("1"), 1);
}

async function promises(js: QuickJS): Promise<void> {
  js.set("load", async (id: string): Promise<User> => {
    await sleep(2);
    if (id === "0") throw new RangeError("no user 0");
    return { name: "user " + id, age: 1, tags: [] };
  });
  const greet = js.evaluate<(id: string, progress: (s: string) => Promise<number>) => Promise<string>>(
    "async (id, progress) => { const u = await load(id); return u.name + ' ' + await progress('half') }");
  same("both wait for each other", await greet("7", async s => { await sleep(1); return s.length; }), "user 7 4");
  same("a rejection of the program", await rejected(() => greet("0", async () => 0)), "RangeError: no user 0");
  same("  caught in JavaScript", await js.evaluate<Promise<string>>("load('0').catch(e => 'caught ' + e.message)"), "caught no user 0");
  same("a rejection of JavaScript", await rejected(() => js.evaluate<Promise<void>>("Promise.reject(new TypeError('js'))")), "TypeError: js");
  same("a wrong value", await rejected(() => js.evaluate<Promise<number>>("Promise.resolve('x')")), "TypeError: QuickJS: expected number, got string");
  same("not a promise", thrown(() => js.evaluate<Promise<number>>("1")), "TypeError: QuickJS: expected promise, got number");

  const order: string[] = [];
  js.set("log", (s: string): void => { order.push(s); });
  js.evaluate<void>("Promise.resolve().then(() => log('microtask')).then(() => log('next')); log('script')");
  order.push("program");
  await sleep(1);
  same("microtasks wait for the program", order, ["script", "program", "microtask", "next"]);
}

async function unhandled(): Promise<void> {
  const reasons: string[] = [];
  using js = new QuickJS({ timeout: 20, onUnhandledRejection: reason => { reasons.push(String(reason)); } });
  js.evaluate<void>("Promise.reject(new Error('nobody')); const p = Promise.reject(1); p.catch(() => {});");
  await sleep(1);
  same("unhandled rejections", reasons, ["Error: nobody"]);
  js.evaluate<void>("Promise.resolve().then(() => { for (;;); })");
  await sleep(60);
  same("a microtask without an end", reasons.slice(1), ["QuickJSLimitError: JavaScript ran longer than its engine allows"]);
  js.evaluate<void>("Promise.resolve().then(() => { throw new Error('in a job') })");
  await sleep(1);
  same("an error in a microtask", reasons.slice(2), ["Error: in a job"]);
}

function limits(): void {
  using js = new QuickJS({ timeout: 30, memoryLimit: 8 << 20 });
  const limitOf = (code: string): string => {
    try {
      js.evaluate<void>(code);
      return "none";
    } catch (error) {
      return error instanceof QuickJSLimitError ? error.limit : String(error);
    }
  };
  same("time", limitOf("for (;;);"), "time");
  same("time in try", limitOf("for (;;) try { for (;;); } catch {} "), "time");
  same("time in a regular expression", limitOf("/(a+)+$/.test('a'.repeat(40) + 'b')"), "time");
  js.set("again", (): void => { js.evaluate<void>("for (;;);"); });
  same("time inside a callback", limitOf("again()"), "time");
  same("memory", limitOf("(() => { const a = []; for (;;) a.push(new Array(1000).fill(1)); })()"), "memory");
  same("memory at once", limitOf("'x'.repeat(1 << 29).split('')"), "memory");
  same("memory of an argument", thrown(() => { js.set("big", "x".repeat(16 << 20)); }), "QuickJSLimitError: JavaScript needs more memory than its engine allows");
  same("memory in try", limitOf("try { 'x'.repeat(1 << 29) } catch {}"), "memory");
  same("no room to join a string", thrown(() => js.evaluate<string>("const half = 'あ'.repeat(3 << 19); half + half")), "QuickJSLimitError: JavaScript needs more memory than its engine allows");
  // What is copied to the program counts as well
  using small = new QuickJS({ memoryLimit: 8 << 20 });
  const copied = (code: string): string => thrown(() => small.evaluate(code));
  same("an endless array", copied("new Array(4294967295)"), "QuickJSLimitError: JavaScript needs more memory than its engine allows");
  same("one text a million times", copied("new Array(1e6).fill('x'.repeat(1e5))"), "QuickJSLimitError: JavaScript needs more memory than its engine allows");
  using slow = new QuickJS({ timeout: 30 });
  const before = performance.now();
  same("time of all getters together", thrown(() => slow.evaluate<number[]>("const a = []; for (let i = 0; i < 1000; i++) Object.defineProperty(a, i, { get() { const end = Date.now() + 5; while (Date.now() < end); return 1 } }); a")),
    "QuickJSLimitError: JavaScript ran longer than its engine allows");
  same("time of an endless array", thrown(() => slow.evaluate("new Array(4294967295)")), "QuickJSLimitError: JavaScript ran longer than its engine allows");
  same("  within bounds", performance.now() - before < 1000, true);
  same("after limits", js.evaluate<number>("6 * 7"), 42);
  same("options", thrown(() => new QuickJS({ timeout: -1 })), "RangeError: QuickJS: timeout must be a positive number");
}

async function endings(): Promise<void> {
  const js = new QuickJS();
  const f = js.evaluate<() => number>("() => 1");
  const never = rejected(() => js.evaluate<Promise<void>>("new Promise(() => {})"));
  js.set("stop", (): void => { js.close(); });
  same("close inside a callback", js.evaluate<string>("stop(); 'went on'"), "went on");
  same("a function of a closed engine", thrown(f), "TypeError: QuickJS: the engine is closed");
  same("a closed engine", thrown(() => js.evaluate<number>("1")), "TypeError: QuickJS: the engine is closed");
  same("a promise of a closed engine", await never, "TypeError: QuickJS: the engine was closed");
  for (const [name, use] of [
    ["close before a promise is taken", x => {
      const { a, b } = x.evaluate<{ a: Promise<number>; b: number }>("stop(); ({ a: Promise.resolve(1), b: 2 })");
      a.catch(() => {});
      return b;
    }],
    ["close in a getter of the program", x => { x.set("o", { get a(): number { x.close(); return 1; }, b: 2 }); return 2; }],
    ["close in the argument of a call", x => {
      const f = x.evaluate<(o: { a: number; b: number }) => number>("o => o.b");
      return f({ get a(): number { x.close(); return 1; }, b: 2 });
    }],
  ] as [string, (x: QuickJS) => number][]) {
    const x = new QuickJS();
    x.set("stop", (): void => { x.close(); });
    same(name, use(x), 2);
    same("  it is closed then", thrown(() => x.evaluate<number>("1")), "TypeError: QuickJS: the engine is closed");
  }
  const loose: { evaluate(code: string): unknown } = new QuickJS();
  same("called through another type", thrown(() => loose.evaluate("1")).startsWith("TypeError: "), true);
  same("memory of a closed engine", js.memoryUsage, 0);
  js.close();

  using a = new QuickJS();
  using b = new QuickJS();
  a.evaluate<void>("globalThis.x = 1");
  same("engines are apart", b.evaluate<string>("typeof x"), "undefined");
  const fromA = a.evaluate<(n: number) => number>("n => n + x");
  b.set("fromA", fromA);
  same("a function from one engine in another", b.evaluate<number>("fromA(1)"), 2);
}

/** References of either side to the other are given back. */
async function references(): Promise<void> {
  using js = new QuickJS();
  js.set("take", (f: () => number): number => f());
  const call = js.evaluate<(f: () => number) => number>("f => f()");
  const round = async (count: number): Promise<number> => {
    for (let i = 0; i < count; i++) {
      js.evaluate<number>("take(() => 1)");
      call(() => i);
      await js.evaluate<Promise<number>>("Promise.resolve(1)");
      if (i % 100 === 0) await sleep(0);
    }
    await sleep(5);
    js.evaluate<void>("0");
    return js.memoryUsage;
  };
  const before = await round(500), after = await round(4000);
  same("memory after 4000 rounds is about that after 500", after < before * 1.5 + 100_000, true);
}

async function worker(): Promise<void> {
  const w = new Worker(new URL("./worker.ts", import.meta.url));
  same("an engine in a worker", await new Promise<unknown>(resolve => { w.on("message", (m: unknown) => { resolve(m); }); }), 42);
  await new Promise<void>(resolve => { w.on("exit", () => { resolve(); }); });
}

{
  using js = new QuickJS();
  values(js);
  refusals(js);
  functions(js);
  await promises(js);
}
await unhandled();
limits();
await endings();
await references();
await worker();
same("its licence", (await thirdPartyNotices()).includes("QuickJS v"), true);
console.log(wrong === 0 ? `${checks} checks` : `${wrong} of ${checks} wrong`);

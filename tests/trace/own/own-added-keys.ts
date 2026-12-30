// A property that a program adds to an object of the library, a function or a class is an own property like any other: every way to list the keys has it, in the order of JavaScript.
type Bag = Record<string, unknown> & { [Symbol.asyncDispose]?: unknown };
class Plain { a = 1; static b = 2; }
class Sub extends Map<string, number> { own = 1; }
const targets: [string, () => object][] = [
  ["promise", () => Promise.resolve(1)],
  ["map", () => new Map([["k", 1]])],
  ["set", () => new Set([1])],
  ["weakmap", () => new WeakMap()],
  ["regexp", () => /a/g],
  ["date", () => new Date(0)],
  ["error", () => new Error("m")],
  ["typed array", () => new Uint8Array(2)],
  ["array buffer", () => new ArrayBuffer(2)],
  ["url", () => new URL("http://a/")],
  ["headers", () => new Headers()],
  ["abort controller", () => new AbortController()],
  ["event target", () => new EventTarget()],
  ["arrow", () => () => 1],
  ["function", () => function f() { return 1; }],
  ["class", () => Plain],
  ["instance", () => new Plain()],
  ["subclass of map", () => new Sub()],
];
function attempt(run: () => unknown): string {
  try { return String(run()); } catch (e) { return (e as Error).name; }
}
// for each question, the answers and who gives them
const answers: Record<string, Record<string, string[]>> = {};
for (const [name, make] of targets) {
  const o = make() as unknown as Bag;
  const line = (what: string, run: () => unknown): void => {
    const same = answers[what] ??= {}, answer = attempt(run);
    (same[answer] ??= []).push(name);
  };
  line("add", () => { o["zeta"] = 1; o["alpha"] = 2; o["12"] = 3; o["3"] = 4; return "ok"; });
  line("add symbol", () => { o[Symbol.asyncDispose] = 5; return "ok"; });
  line("read", () => [o["zeta"], o["alpha"], o["12"], o["3"], o[Symbol.asyncDispose]].join());
  line("keys", () => Object.keys(o).join());
  line("values", () => Object.values(o).map(v => typeof v).join());
  line("entries", () => Object.entries(o).map(e => e[0]).join());
  const callable = typeof o === "function"; // deviation 54: getOwnPropertyNames refuses a function; it has no JSON text
  if (!callable) line("names", () => Object.getOwnPropertyNames(o).filter(k => !["length", "name", "arguments", "caller", "prototype", "stack", "message", "lastIndex"].includes(k)).join());
  line("hasOwn", () => [Object.hasOwn(o, "zeta"), Object.hasOwn(o, "3"), Object.hasOwn(o, "none")].join());
  line("in", () => ["zeta" in o, "3" in o, "none" in o].join());
  line("for-in", () => { const seen: string[] = []; for (const k in o) if (Object.hasOwn(o, k)) seen.push(k); return seen.join(); });
  line("spread", () => { const c = { ...o } as Bag; return Object.keys(c).join() + "|" + String(c[Symbol.asyncDispose]); });
  line("assign", () => { const c: Record<string, unknown> = {}; Object.assign(c, o as Record<string, unknown>); return Object.keys(c).join() ; });
  if (!callable) line("json", () => JSON.stringify(o));
  line("reflect", () => Reflect.ownKeys(o).filter(k => k === "zeta" || k === "3").length);
  line("delete", () => { const done = delete (o as Record<string, unknown>)["zeta"]; return done + "," + ("zeta" in o) + "," + Object.keys(o).join(); });
  line("add again", () => { o["zeta"] = 6; return Object.keys(o).join(); });
}
for (const what of Object.keys(answers)) for (const answer of Object.keys(answers[what]!)) console.log(`${what}: ${answer} <- ${answers[what]![answer]!.join(", ")}`);

// among the keys that are not enumerable
const re = /a/g as unknown as Record<string, unknown>, fn = function named(): number { return 1; } as unknown as Record<string, unknown>;
for (const o of [re, fn]) { o["b"] = 1; o["1"] = 2; }
console.log(Object.getOwnPropertyNames(re).join(), Reflect.ownKeys(re).join(), Reflect.ownKeys(fn).join());

// the fields of a subclass
class Sx extends Set<number> { own = 1; }
class Wx extends WeakMap<object, number> { own = 1; }
class Dx extends Date { own = 1; }
class Ex extends Error { own = 1; }
class Tx extends Uint8Array { own = 1; }
class Bx extends ArrayBuffer { own = 1; }
class Vx extends EventTarget { own = 1; }
class Hx extends Headers { own = 1; }
class Ux extends URL { own = 1; }
class Ax extends AbortController { own = 1; }
for (const o of [new Sx(), new Wx(), new Dx(0), new Ex("m"), new Tx(1), new Bx(1), new Vx(), new Hx(), new Ux("http://a/"), new Ax()]) {
  const seen: string[] = [];
  for (const k in o) if (Object.hasOwn(o, k)) seen.push(k);
  console.log(o.constructor.name, Object.keys(o).join(), seen.join(), Object.entries(o).length, Object.keys({ ...(o as object) }).join());
}

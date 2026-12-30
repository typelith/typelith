// @deviation: #74 — a write over a function of the library throws a TypeError; JavaScript replaces the function
function tried(name: string, f: () => unknown): void {
  try { console.log(name, f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : "other"); }
}
tried("Date", () => { const o: { now: () => number } = Date; o.now = () => 42; });
tried("Object", () => { const o: { keys: (o: {}) => string[] } = Object; o.keys = () => ["x"]; });
tried("Array", () => { const o: { isArray: unknown } = Array; o.isArray = () => true; });
tried("Number", () => { const o: { isInteger: (o: unknown) => boolean } = Number; o.isInteger = () => true; });
tried("String", () => { const o: { fromCharCode: (...o: number[]) => string } = String; o.fromCharCode = () => "x"; });
tried("BigInt", () => { const o: { asIntN: unknown } = BigInt; o.asIntN = 1; });
tried("Promise", () => { const o: { resolve: unknown } = Promise; o.resolve = 1; });
tried("Map", () => { const o: { groupBy: unknown } = Map; o.groupBy = 1; });
tried("URL", () => { const o: { canParse: (x: string) => boolean } = URL; o.canParse = () => true; });
tried("Math", () => { const o: { max: () => number } = Math; o.max = () => 42; });
tried("JSON", () => { const o: { parse: unknown } = JSON; o.parse = 1; });
tried("Intl", () => { const o: { NumberFormat: unknown } = Intl; o.NumberFormat = 1; });
tried("Atomics", () => { const o: { load: unknown } = Atomics; o.load = 1; });
tried("Reflect", () => { const o: { has: unknown } = Reflect; o.has = 1; });
tried("console", () => { const o: { info: (x: string) => void } = console; o.info = () => {}; });
tried("performance", () => { const o: { now: () => number } = performance; o.now = () => 42; });
console.log(Date.now() > 42, Object.keys({}).length, Array.isArray(1), Number.isInteger(1.5), String.fromCharCode(65), Math.max(1, 2), JSON.parse("1") as number);
// The methods of arrays and functions, where the receiver is known and where it is not.
type Pop = { pop: () => number | undefined };
function put(o: Pop): void { o.pop = () => 42; }
const list = [1, 2, 3], key: string = ["po", "p"].join("");
tried("array", () => { const o: Pop = list; o.pop = () => 42; });
tried("array, parameter", () => put(list));
tried("array, Reflect.set", () => Reflect.set(list, "pop", () => 42));
tried("array, Reflect.set, computed", () => Reflect.set(list, key, () => 42));
tried("array, computed", () => { (list as unknown as Record<string, unknown>)[key] = () => 42; });
tried("function", () => { const f = (): number => 1, o: { call: (x: unknown) => number } = f; o.call = () => 2; });
console.log(list.pop(), list.length);
// What is data stays writable.
const sized: { length: number } = list;
sized.length = 1;
const own: Pop = { pop: () => 1 };
put(own);
console.log(list.join(), own.pop());

// Own properties that are not enumerable: Object.keys, JSON and spread leave them out, getOwnPropertyNames and Reflect.ownKeys have them.
type Bag = Record<string, unknown>;
const loose = (o: object): Bag => o as Bag;
const own = (keys: string[]): string => keys.filter((k) => k !== "stack").join();
class Failure extends AggregateError { extra = 1; }
class Stop extends DOMException { reason = 2; }
const renamed = new AggregateError([1], "m");
renamed.name = "Renamed";
const values: [string, object][] = [
  ["regexp", /a/g], ["error", new Error("m", { cause: 1 })], ["error without text", new Error()], ["aggregate", new AggregateError([1], "m")],
  ["aggregate subclass", new Failure([1], "m")], ["renamed", renamed], ["suppressed", new SuppressedError(1, 2, "m")],
];
for (const [name, v] of values) {
  console.log(name, Object.keys(v).join(), JSON.stringify(v), Object.keys({ ...v }).join(), own(Object.getOwnPropertyNames(v)), own(Reflect.ownKeys(v) as string[]));
}
for (const e of [new DOMException("a", "AbortError"), new Stop("b", "TimeoutError")]) console.log(Object.keys(e).join(), JSON.stringify(e), e.name, e.code);

const aggregate = new AggregateError([1, 2]), suppressed = new SuppressedError("e", "s");
console.log(JSON.stringify({ ...aggregate }), JSON.stringify(aggregate), aggregate.errors.length, "errors" in aggregate, Object.hasOwn(aggregate, "errors"));
console.log(JSON.stringify({ ...suppressed }), suppressed.error, suppressed.suppressed, Object.entries(suppressed).length);
const re = /a/g;
re.lastIndex = 3;
console.log(JSON.stringify({ ...re }), re.lastIndex, Object.hasOwn(re, "lastIndex"), Object.hasOwn(re, "source"), Reflect.deleteProperty(re, "lastIndex"));
console.log(Object.getOwnPropertyNames(new Error("m")).includes("stack"));

// a function's keys
const arrow = (a: number): number => a, plain = function named(): number { return 1; };
class Empty {}
class Fields { static b = 1; static 2 = 3; }
for (const f of [arrow, plain, Empty, Fields]) console.log((Reflect.ownKeys(f) as string[]).join());

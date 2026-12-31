const names = (o: unknown): void => console.log(Object.getOwnPropertyNames(o));
class Base { a = 1; #secret = 2; get secret(): number { return this.#secret; } method(): void {} }
class Derived extends Base { private b = 2; protected c = 3; opt?: string; sum(): number { return this.b + this.c; } }
names({ y: 1, x: 2, 7: 3, 1: 4 });
names(new Derived());
names({ get g() { return 1; }, set s(_v: number) {}, m() {} });
names([10, 20]);
names([]);
names("hé");
names(new Uint8Array(2));
names(/x/g);
names(new Map([[1, 2]]));
names(new Set());
names(5);
names(true);
const dict: Record<string, number> = { b: 1 };
dict["a"] = 2;
names(dict);
names(Object.freeze({ f: 1 }));
names({ [Symbol.iterator]: () => [][Symbol.iterator](), k: 1 });
// the own names of errors
const errorNames = (e: Error): void => console.log(Object.getOwnPropertyNames(e));
errorNames(new Error("m"));
errorNames(new Error());
errorNames(new TypeError("m", { cause: 1 }));
class Mine extends Error { constructor() { super("mine"); this.name = "Mine"; } }
errorNames(new Mine());
errorNames(new AggregateError([1], "many"));
try { names(null); } catch (e) { console.log(e instanceof TypeError && e.message); }
console.log(Object.getOwnPropertyNames({ q: 1 }).map((s) => s.length));
// what the objects of the library hold is no order that V8 promises
const sorted = (o: unknown): void => console.log(Object.getOwnPropertyNames(o).sort().filter((n) => ["PI", "max", "parse", "stringify", "log", "digest", "toString"].includes(n)));
for (const o of [Math, JSON, console, crypto.subtle]) sorted(o);

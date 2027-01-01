// @deviation: #2 — No prototype chain: `key in obj` does not see the members of Object.prototype (JS: true); a class's methods and accessors it does. The accessors of the chain itself do not exist
export {};
console.log("toString" in { x: 1 }, "hasOwnProperty" in { x: 1 });
class A { m(): number { return 1; } }
const names: string[] = ["toString", "m"];
for (const name of names) console.log(name in new A());
// the members of Object.prototype that reach into the chain: of a literal and an instance that the compiler knows, and of an open value
type Chain = { __proto__: unknown; __defineGetter__: unknown; __defineSetter__: unknown; __lookupGetter__: unknown; __lookupSetter__: unknown };
type Calls = { __lookupGetter__(k: string): unknown };
const literal = { x: 1 }, instance = new A(), open: unknown = { x: 1 };
for (const o of [literal, instance, open] as unknown as Chain[]) console.log(o.__proto__, o.__defineGetter__, o.__defineSetter__, o.__lookupGetter__, o.__lookupSetter__, "__proto__" in o, "__lookupGetter__" in o);
console.log((literal as unknown as Chain).__proto__, (instance as unknown as Chain).__lookupSetter__);
for (const f of [() => (literal as unknown as Calls).__lookupGetter__("x"), () => (open as Calls).__lookupGetter__("x")]) try { console.log(f()); } catch (e) { console.log((e as Error).name); }

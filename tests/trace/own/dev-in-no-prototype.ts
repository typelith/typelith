// @deviation: #2 — No prototype chain: `key in obj` does not see the members of Object.prototype (JS: true); a class's methods and accessors it does
export {};
console.log("toString" in { x: 1 }, "hasOwnProperty" in { x: 1 });
class A { m(): number { return 1; } }
const names: string[] = ["toString", "m"];
for (const name of names) console.log(name in new A());

// Reflect.set answers false for a write that cannot happen (a frozen object, a getter-only accessor), for a literal key and a computed key alike.
// (A class instance's getter-only accessor answers false too: own/reflect-set-class-readonly.)
const frozen: unknown = Object.freeze({ f: 1 });
const open: unknown = { a: 1 };
const getterOnly: unknown = { get g(): number { return 1; } };
const k = ["g"].join("");
console.log(Reflect.set(frozen, "f", 2), Reflect.set(frozen, ["f"].join(""), 2));
console.log(Reflect.set(getterOnly, "g", 5), Reflect.set(getterOnly, k, 5));
console.log(Reflect.set(open, "a", 3), Reflect.set(open, ["a"].join(""), 4), Reflect.get<number>(open, "a"));

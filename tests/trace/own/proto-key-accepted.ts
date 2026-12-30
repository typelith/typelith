// A shorthand and a computed key named `__proto__` are ordinary properties, and a pattern only reads one.
const __proto__ = 1;
const o = { __proto__, a: 2 };
const c = { ["__proto__"]: 3, a: 2 };
console.log(Object.keys(o), Object.keys(c), o["__proto__"], c["__proto__"]);
let taken = 0;
({ __proto__: taken } = o);
const { __proto__: also } = c;
console.log(taken, also);

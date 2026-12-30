// `__proto__: v` sets the prototype in JavaScript. A shorthand, a computed key and a pattern do not.
const o = { __proto__: { b: 1 }, a: 2 };
const p = { "__proto__": null, a: 2 };
const __proto__ = 1;
console.log(Object.keys(o), Object.keys(p), Object.keys({ __proto__, a: 1 }));

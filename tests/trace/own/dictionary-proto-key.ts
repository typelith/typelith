// @deviation: #18 — `__proto__` is an ordinary key of a dictionary; JavaScript changes the prototype or does nothing
const d: Record<string, unknown> = {};
d["__proto__"] = 1;
d["a"] = 2;
console.log(Object.keys(d), d["__proto__"]);
delete d["__proto__"];
console.log(Object.keys(d));

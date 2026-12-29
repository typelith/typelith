const deep = { a: { b: { c: { d: { e: 1 } } } }, list: [[[[1]]]] };
console.dir(deep);
console.dir(deep, { depth: 0 });
console.dir(deep, { depth: 1 });
console.dir(deep, { depth: null });
console.dir(deep, {});
console.dir("a string");
console.dir("%s", { depth: 1 });
console.dir(-0);
console.dir(null);
console.dir(undefined);
console.dir([1, "x", new Map([["k", { v: 1 }]])]);
console.dir(new Error("message").message);
// assert writes nothing to stdout, whatever the condition
console.assert(true, "no");
console.assert(1 < 2);
const c: Console = console;
c.dir({ n: 1 });

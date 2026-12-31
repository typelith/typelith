// console.log of a promise: what it was settled with, at any depth.
const show = (p: unknown): void => console.log(p, { a: { b: { c: p } } }, { a: { b: p } });
show(Promise.resolve(1)); show(Promise.resolve(undefined)); show(new Promise(() => {})); const r = Promise.reject(new Error("x").message); r.catch(() => {}); show(r);
const q = Promise.resolve({ a: { b: { c: 1 } } }); show(q); show([q, Promise.resolve("s")]); const self: { p?: unknown } = {}; self.p = Promise.resolve(self); console.log(self);
show(Promise.resolve("a long text a long text a long text a long text a long text a long text a long text")); show(Promise.resolve([1, 2, 3, 4, 5, 6, 7, 8]));

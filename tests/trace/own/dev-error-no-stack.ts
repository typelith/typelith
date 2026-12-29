// @deviation: #51 — Error objects have no stack: no own `stack`, reads undefined (V8 builds a stack trace string).
const e = new Error("boom");
console.log(Object.hasOwn(e, "stack"), (e as { stack?: string }).stack === undefined);

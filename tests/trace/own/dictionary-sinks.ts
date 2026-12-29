// Shape sinks from probe-dict-shape are rejected in packages/compiler-frontend/test/dictionary.test.mjs.
const r: Record<string, number> = { a: 1 };
const s: { [k: string]: number } = r;
console.log(s.a);
const t: Record<string, number> = s;
console.log(t["a"]);
const u: unknown = r;
const o: object = r;
console.log(typeof u, typeof o);

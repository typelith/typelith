// Property names may hold any character. Two captured objects with different names never share one body.
interface P { a?: number; b?: number; "a\u0001b"?: number; "b\",\"c"?: number; c?: number }
const jobs: (() => string)[] = [];
function save(p: P): void {
  jobs.push(() => ["a" in p, "b" in p, "a\u0001b" in p, "b\",\"c" in p, "c" in p, p.a ?? 0, p["a\u0001b"] ?? 0].join("/"));
}
function main(): void {
  save({ a: 1, b: 2 });
  save({ "a\u0001b": 3 });
  save({ b: 4, c: 5 });
  save({ "b\",\"c": 6 });
}
main();
for (const f of jobs) console.log(f());

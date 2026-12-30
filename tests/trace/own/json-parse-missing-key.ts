// A key that is missing in the text is no property of the result of a typed JSON.parse, also when its type is T | undefined.
interface P { a: number | undefined; b?: string; c: string | null | undefined; d: number }
const p = JSON.parse<P>('{"d":1}');
console.log(p, Object.keys(p), "a" in p, "b" in p, p.a, p.c, Object.hasOwn(p, "a"));
const q = JSON.parse<P>('{"c":null,"d":2,"a":3}');
console.log(q.a, q.c, "c" in q, "b" in q);
console.log(JSON.stringify(p), JSON.stringify({ ...p, a: 5 }));
p.a = 7;
console.log("a" in p, p.a, Object.keys(p).sort().join());
const list = JSON.parse<{ v: { x: number | undefined }[] }>('{"v":[{},{"x":1}]}');
console.log(list.v.map((o) => Object.keys(o).length).join(), list.v[0]!.x);
console.log("u" in JSON.parse<{ u: unknown }>("{}"));

// @deviation: #13 — Enumerating a static object in the slot order declared by its TypeInfo is the deterministic contract of Typelith static objects
// Node retains the JSON key order c,b,a and b,a (array elements b,a;a,b).
interface P {
  a: number;
  b: string;
  c?: boolean;
}
const p: P = JSON.parse('{"c":true,"b":"x","a":1}');
console.log(Object.keys(p).join(","), JSON.stringify(p));
const q: P = JSON.parse('{"b":"y","a":2}');
console.log(Object.keys(q).join(","), JSON.stringify(q));
const ps: P[] = JSON.parse('[{"b":"z","a":3},{"a":4,"b":"w"}]');
console.log(ps.map((o: P): string => Object.keys(o).join(",")).join(";"));
// values are unaffected
console.log(p.a, p.b, p.c, q.a, q.b, q.c === undefined, ps[0]!.a, ps[1]!.b);

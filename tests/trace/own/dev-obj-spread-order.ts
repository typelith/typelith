// Object spread copies the own keys in the source object's own (runtime) order, as in JS.
interface P {
  a: number;
  b: number;
  c: number;
}
interface Q {
  a: number;
  b?: string;
  c: string;
}
function id<T>(x: T): T {
  return x;
}
const src: P = id<P>({ c: 1, a: 2, b: 3 });
console.log(Object.keys(src).join(","), JSON.stringify(src));
const sp = { ...src };
console.log(Object.keys(sp).join(","), JSON.stringify(sp));
const sx = { ...src, x: 4 };
console.log(Object.keys(sx).join(","), JSON.stringify(sx));
const { a, ...rest } = src;
console.log(a, Object.keys(rest).join(","), JSON.stringify(rest));
const q: Q = id<Q>({ c: "z", b: "y", a: 1 });
const { c, ...qr } = q;
console.log(c, Object.keys(qr).join(","), JSON.stringify(qr));
const q2: Q = id<Q>({ c: "w", a: 2 });
const qs = { ...q2, d: true };
console.log(Object.keys(qs).join(","), JSON.stringify(qs), "b" in qs);
// values are unaffected
console.log(sp.a, sp.b, sp.c, sx.x, rest.b, rest.c, qr.a, qr.b);

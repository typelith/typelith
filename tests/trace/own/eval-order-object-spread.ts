// Object entries (including overwritten values and spread reads) run in source order.
function f(): number { console.log("f"); return 1; }
function g(): { b: number } { console.log("g"); return { b: 2 }; }
function h(): number { console.log("h"); return 3; }
function override(): { a?: number } { return { a: h() }; }
const simple = { a: f(), ...g(), c: h() };
console.log(simple.a, simple.b, simple.c);

function snapshots(): void {
  let n = 10;
  const src = { x: 20 };
  const result = { a: n, ...src, b: (n = 11, src.x = 21), ...{ c: n } };
  console.log(result.a, result.x, result.b, result.c, n, src.x);
  const overwritten = { a: f(), ...override(), ...g() };
  console.log(overwritten.a, overwritten.b);
}
function nullable(src: { b?: number } | null): void {
  const result = { a: f(), ...src, c: h(), ...g() };
  console.log(result.a, result.b, result.c);
}
snapshots();
nullable(null);
nullable({ b: 8 });

// static evaluation audit: literal-typed keys on objects are still evaluated; static members of classes / builtins use constant keys
let n = 0;
function g(): number { return ++n; }
function kx(): "x" { n += 10; return "x"; }
function kpi(): "PI" { n += 100; return "PI"; }
function ka(): "A" { n += 1000; return "A"; }
enum E { A = 1, B = 2 }
class C { static x: number = 1; static m(): number { return 7; } }
const o = { x: 1, y: 2 };
o[kx()] = 9; console.log(o.x, n);
const k2 = kx(); console.log(C[k2], o[k2], n);
class G { get k(): "x" { n += 5; return "x"; } static get sk(): "y" { n += 7; return "y"; } }
const gi = new G();
console.log((g(), Math.PI) > 3, n);
const KX = "x"; const K = { a: "x" } as const; enum E2 { x = "x" }
class S { static readonly sk = "x"; }
console.log(C[KX], C[K.a], C[E2.x], C["x"], Math["PI"] > 3, n);
const lit2 = { [KX]: 2 }; const lit3 = { [E2.x]: 3 }; const lit4 = { [S.sk]: 4 };
console.log(lit2.x, lit3.x, lit4.x, n);
console.log((g(), [1]).length, (g(), "ab").length, (g(), g).name, n);

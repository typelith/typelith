// ts-conformance constEnums/constEnumPropertyAccess3: a method call on an enum value binds Number / String methods by the member's primitive value.
// const enum member reads are inlined to literals in the frontend, likewise ordinary enums and locals of enum type; mixed number/string enums dispatch to the two owners by value.
const enum E {
  A = ~1,
  B = -1,
  C = ~(1 + 1),
  D = -(1 + 2),
  E = 1 - 10,
  S = "s",
}
enum F { A = 3, S = "t" }
enum M { N = 2, S = "u" }

console.log(E.A.toString(), E.B.toString(), E.C.toString(), E.D.toString(), E["E"].toString());
console.log(E["A"].toString(16), E.D.toFixed(2), E.S.toUpperCase(), E.S.concat("a", "b"), E.S.length);
console.log(F.A.toString(), F["A"].toFixed(1), F.S.toUpperCase(), F.A.toExponential(1));
const e: E = E.A;
const f: F = F.A;
console.log(e.toString(), f.toString(2), f.toPrecision(3));
const show = (k: M): string => k.toString();
console.log(show(M.N), show(M.S), M.N.toFixed(2), M.S.length, M.S.at(0));

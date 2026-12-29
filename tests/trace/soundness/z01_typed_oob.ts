// Soundness probe z01_typed_oob. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
// An index read of a typed array is already number | undefined under noUncheckedIndexedAccess (`const v: number = u[99]` reports TS2322 at compile time);
// this throws because tsc narrows `u[99]` to number after the assignment `u[99] = 5` (tsc's flow analysis is unsound for out-of-range writes), and the
// undefined that is read entering number storage makes CHECKED throw TypeError.
const u = new Uint8Array(4);
const a: unknown = (u[99] = 5);
console.log(a);
console.log(u[99]);
const v = u[99];
console.log(v === undefined);

// `RangeError: Array index 8 out of range for length 3` in a native Stage 1 self-build: when TFA (mir/tfagraph.ts scanExpr) decides TDZ holes it
// counts `new` by class number, and the count table must not start as an empty array written directly by class number: Node makes a sparse array, but subset arrays have no holes, and the native compiler
// writes out of bounds at the first `new` whose class numbers skip. This case has a TDZ inside a function (a closure built before the declaration reads a local let, leaving tdzGet), several classes,
// and a `new` of a high-numbered class first: when bootstrap stage 3 compiles it with the native lith it reaches that table.
class A0 { v = 0; }
class A1 { v = 1; }
class A2 { v = 2; }
class A3 { v = 3; }
class A4 { v = 4; }
class A5 { v = 5; }
class A6 { v = 6; }
class A7 { v = 7; }
class A8 { v = 8; }
class A9 { v = 9; }

function late(): number {
  return new A9().v + new A7().v;
}

function check(name: string, f: () => unknown): void {
  try {
    console.log(name, f());
  } catch (e) {
    console.log(name, e instanceof ReferenceError, (e as Error).message);
  }
}

function local(): void {
  const get = (): number => v + late();
  check("before", get);
  let v = new A8().v;
  check("after", get);
}

console.log(late());
local();
const all = [new A0(), new A1(), new A2(), new A3(), new A4(), new A5(), new A6()];
let s = 0;
for (const o of all) s += o.v;
console.log(s);
